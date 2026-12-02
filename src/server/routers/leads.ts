import { z } from "zod"
import { TRPCError } from "@trpc/server"
import { router, authedProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { listPage } from "../list-query"
import {
  LIMITS,
  listPageSchema,
  emailSchema,
  optionalText,
  phoneSchema,
  shortTextSchema,
} from "../validation"
import { LeadStatus } from "@/generated/prisma/client"

/**
 * Заявки из verso (POST /api/webhooks/verso) — входящий поток. Вебхук создаёт
 * лиды, но до волны 2 на них можно было только смотреть: `Lead.contactId` и
 * `Lead.dealId` не писались нигде, поэтому `CONVERTED` был статусом-обещанием
 * без пути к нему. `convert` закрывает разрыв «заявка → контакт + сделка»,
 * `create` — ручную заявку с экрана.
 */

const intakeSchema = z
  .object({
    name: shortTextSchema,
    email: emailSchema,
    phone: phoneSchema,
    telegram: shortTextSchema,
    message: optionalText(),
  })
  .refine(
    (v) => [v.name, v.email, v.phone, v.telegram, v.message].some((s) => s !== "" && !!s),
    { message: "Заполните хотя бы имя, контакт или текст заявки" },
  )

/** Пустая строка схемы ввода означает «поля нет», в базе — null. */
function blankToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

/**
 * Имя для контакта и заголовка сделки: у заявки из формы может не быть имени
 * вовсе, и конвертация не имеет права на этом падать — заявка уже получена.
 */
function leadDisplayName(lead: { name: string | null; email: string | null }): string {
  return (
    blankToNull(lead.name) ??
    blankToNull(lead.email)?.split("@")[0] ??
    "Заявка без имени"
  )
}

export const leadsRouter = router({
  getAll: authedProcedure.input(listPageSchema.optional()).query(async ({ input }) => {
    return listPage(
      input,
      (page) =>
        prisma.lead.findMany({
          include: { contact: true, deal: true },
          orderBy: { createdAt: "desc" },
          take: page.take,
          skip: page.skip,
        }),
      () => prisma.lead.count(),
    )
  }),

  setStatus: authedProcedure
    .input(z.object({ id: z.string(), status: z.nativeEnum(LeadStatus) }))
    .mutation(async ({ input }) => {
      return prisma.lead.update({
        where: { id: input.id },
        data: { status: input.status },
      })
    }),

  /** Ручная заявка: не всякое обращение приходит через форму verso. */
  create: authedProcedure.input(intakeSchema).mutation(async ({ input }) => {
    return prisma.lead.create({
      data: {
        name: blankToNull(input.name),
        email: blankToNull(input.email),
        phone: blankToNull(input.phone),
        telegram: blankToNull(input.telegram),
        message: blankToNull(input.message),
        status: "NEW",
      },
    })
  }),

  /**
   * Конвертация в контакт + сделку. Одна транзакция: контакт без сделки или
   * лид со ссылкой на удалённый контакт невозможны — half-converted запись
   * выглядела бы как успешная конвертация.
   *
   * Идемпотентность держится на статусе, а не на кнопке: второй клик (или
   * второй клиент с той же вкладки) получает CONFLICT, а не вторую сделку.
   * Проверка «уже сконвертирован» смотрит и на ссылки — тестовые и вручную
   * привязанные лиды с `dealId` при статусе NEW тоже не должны породить дубль.
   */
  convert: authedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      const lead = await prisma.lead.findUnique({ where: { id: input.id } })
      if (!lead) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Заявка не найдена — обновите страницу" })
      }
      if (lead.status === "CONVERTED" || lead.contactId || lead.dealId) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Заявка уже конвертирована в контакт и сделку",
        })
      }
      if (lead.status === "LOST") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Отклонённую заявку нельзя конвертировать — сначала верните статус",
        })
      }

      const email = blankToNull(lead.email)
      const displayName = leadDisplayName(lead)
      const [firstPart, ...restParts] = displayName.split(/\s+/)
      const first = firstPart.slice(0, LIMITS.shortName)
      const last = restParts.join(" ").slice(0, LIMITS.shortName) || null

      return prisma.$transaction(async (tx) => {
        if (email) {
          // Дедуп по e-mail: SQLite без NOCASE и уникального индекса на
          // Contact.email нет, поэтому сравниваем точное значение и его нижний
          // регистр. Контакт, заведённый вручную как «Ivan@X.Ru», этим не
          // ловится — полной нормализации e-mail в проекте нет нигде.
          const dup = await tx.contact.findFirst({
            where: { email: { in: [...new Set([email, email.toLowerCase()])] } },
            select: { id: true },
          })
          if (dup) {
            throw new TRPCError({
              code: "CONFLICT",
              message: `Контакт с e-mail ${email} уже есть — конвертация отменена`,
            })
          }
        }

        const contact = await tx.contact.create({
          data: { firstName: first, lastName: last, email, phone: blankToNull(lead.phone) },
        })
        // Новая сделка — на первый этап воронки, как в deals.create: иначе её
        // не видно ни на доске, ни в списке по этапу.
        const stage = await tx.pipelineStage.findFirst({ orderBy: { order: "asc" } })
        const deal = await tx.deal.create({
          data: {
            title: `Заявка: ${displayName}`.slice(0, LIMITS.title),
            description: blankToNull(lead.message)?.slice(0, LIMITS.text) ?? null,
            contactId: contact.id,
            stageId: stage?.id,
          },
        })
        return tx.lead.update({
          where: { id: lead.id },
          data: { contactId: contact.id, dealId: deal.id, status: "CONVERTED" },
          include: { contact: true, deal: true },
        })
      })
    }),
})
