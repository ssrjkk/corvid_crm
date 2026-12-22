import type { Prisma } from "@/generated/prisma/client"
import type { Context } from "./context"

/**
 * Append-only журнал действий (P1).
 *
 * Контракт:
 * - запись создаётся ТОЛЬКО внутри транзакции мутации (`tx`), поэтому откат
 *   мутации откатывает и запись, а успешная мутация не может «потерять» след;
 * - пароли, хеши, токены и содержимое секретов в снимки не попадают;
 * - API на изменение/удаление записей нет — читает только ADMIN.
 */

type AuditTx = Prisma.TransactionClient

export type AuditAction =
  | "activity.delete"
  | "company.delete"
  | "contact.delete"
  | "custom_field.delete"
  | "deal.delete"
  | "invoice.delete"
  | "project.delete"
  | "stage.delete"
  | "task.delete"
  | "user.create"
  | "user.activate"
  | "user.deactivate"
  | "user.role"
  | "user.password_change"
  | "user.password_reset"
  | "user.sessions_revoke"

export type AuditEntityType =
  | "Activity"
  | "Company"
  | "Contact"
  | "CustomField"
  | "Deal"
  | "Invoice"
  | "Project"
  | "PipelineStage"
  | "Task"
  | "User"

type AuditEntry = {
  action: AuditAction
  entityType: AuditEntityType
  entityId: string
  /** Снимок значимых полей до мутации. Пароли и токены запрещены. */
  before?: Prisma.InputJsonValue
  /** Снимок после мутации; для удаления отсутствует. */
  after?: Prisma.InputJsonValue
}

/**
 * Пишет ровно одну запись в журнал. Вызывать только с транзакционным
 * клиентом: иначе запись переживёт откат мутации и журнал начнёт врать.
 */
export async function recordAudit(
  tx: AuditTx,
  ctx: Pick<Context, "user" | "session">,
  entry: AuditEntry,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      actorId: ctx.user?.id ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      ip: ctx.session?.session.ipAddress ?? null,
      userAgent: ctx.session?.session.userAgent ?? null,
      ...(entry.before === undefined ? {} : { before: entry.before }),
      ...(entry.after === undefined ? {} : { after: entry.after }),
    },
  })
}

/** Дата в снимке — ISO-строка: JSON не умеет Date, а время обязано читаться. */
export function auditDate(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null
}

/** Decimal в снимке — строкой: JSON не умеет Decimal без потери точности. */
export function auditDecimal(value: { toString(): string } | null | undefined): string | null {
  return value == null ? null : value.toString()
}
