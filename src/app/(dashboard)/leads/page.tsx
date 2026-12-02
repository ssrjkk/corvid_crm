"use client"

import Link from "next/link"
import { trpc } from "@/lib/trpc/client"
import { QueryError } from "@/components/query-error"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { RecordCardTitle } from "@/components/record-card-title"
import { StatusBadge } from "@/components/status-badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Inbox, Mail, Phone, Send, Handshake, User } from "lucide-react"
import { format } from "date-fns"
import { ru } from "date-fns/locale"
import { toast } from "sonner"
import { leadStatusLabels } from "@/lib/labels"
import { usePermissions } from "@/lib/use-permissions"
import type { RouterOutputs } from "@/server/routers/_app"

type Lead = RouterOutputs["leads"]["getAll"][number]

/**
 * Заявки из verso. До этой страницы лид существовал только в базе: вебхук его
 * писал, а ни один экран его не читал. Формат meta диктует
 * parseSubmissionEvent (src/lib/verso-webhook.ts) — здесь он только читается.
 */

/** Ключи формы нормализуются так же, как при приёме (normKey из verso-webhook). */
function normKey(key: string) {
  return key.trim().toLowerCase().replace(/[\s._-]+/g, "")
}

const MAPPED_KEYS = new Set(["name", "имя", "contactname", "fio", "фио", "yourname", "email", "emailaddress", "mail", "почта", "phone", "phonenumber", "tel", "телефон", "mobile", "номер", "telegram", "telegramusername", "tg", "телеграм", "message", "сообщение", "comment", "комментарий", "text", "question", "вопрос", "desiredresult"])

type LeadMeta = {
  formName?: string | null
  formSlug?: string | null
  fields?: Record<string, string | number | boolean | null>
}

function parseMeta(raw: string | null | undefined): LeadMeta {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as LeadMeta) : {}
  } catch {
    return {}
  }
}

/** Telegram-хендл из заявки — внешние данные: ссылка строится только для безопасной формы. */
function telegramHref(value: string | null): string | null {
  if (!value) return null
  const handle = value.trim().replace(/^@/, "")
  return /^[A-Za-z0-9_]{4,32}$/.test(handle) ? `https://t.me/${handle}` : null
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function emailHref(value: string | null): string | null {
  const raw = value?.trim()
  return raw && EMAIL_SHAPE.test(raw) ? `mailto:${raw}` : null
}

function telHref(value: string | null): string | null {
  if (!value) return null
  const digits = value.replace(/[^\d+]/g, "")
  return /^\+?\d{4,15}$/.test(digits) ? `tel:${digits}` : null
}

export default function LeadsPage() {
  const { canWrite } = usePermissions()
  const utils = trpc.useUtils()
  const { data: leads, isLoading, isError, refetch } = trpc.leads.getAll.useQuery()
  const setStatus = trpc.leads.setStatus.useMutation({
    onSuccess: (updated) => {
      utils.leads.getAll.invalidate()
      toast.success(`Статус заявки: ${leadStatusLabels[updated.status] ?? updated.status}`)
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Заявки</h1>
        <p className="text-muted-foreground">Обращения с сайтов, доставленные вебхуком verso</p>
      </div>

      {isLoading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Загрузка…</p>
      ) : isError ? (
        <QueryError subject="заявки" onRetry={refetch} />
      ) : (
        <div className="space-y-3">
          {leads?.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Заявок пока нет — они появятся, когда verso доставит первую заявку
            </p>
          )}
          {leads?.map((lead, index) => (
            <LeadCard
              key={lead.id}
              lead={lead}
              index={index}
              canWrite={canWrite}
              pending={setStatus.isPending}
              onStatus={(status) => setStatus.mutate({ id: lead.id, status: status as Lead["status"] })}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function LeadCard({
  lead,
  index,
  canWrite,
  pending,
  onStatus,
}: {
  lead: Lead
  index: number
  canWrite: boolean
  pending: boolean
  onStatus: (status: string) => void
}) {
  const meta = parseMeta(lead.meta)
  const title = lead.name ?? meta.formName ?? "Заявка без имени"
  const fields = meta.fields ?? {}
  const extra = Object.entries(fields)
    .filter(([key]) => !MAPPED_KEYS.has(normKey(key)))
    .slice(0, 12)

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <RecordCardTitle text={title} icon={<Inbox className="mt-0.5 h-4 w-4 shrink-0" />} />
            <p className="mt-0.5 text-xs text-muted-foreground">
              {format(new Date(lead.createdAt), "dd MMM yyyy HH:mm", { locale: ru })}
            </p>
            {meta.formName && title !== meta.formName && (
              <p className="mt-0.5 text-xs text-muted-foreground">Форма: {meta.formName}</p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            <StatusBadge kind="lead" status={lead.status} />
            {canWrite && (
              <Select
                value={lead.status}
                onValueChange={(v: string) => onStatus(v)}
                items={leadStatusLabels}
              >
                <SelectTrigger
                  id={`lead-status-${index}`}
                  aria-label={`Статус заявки: ${title}`}
                  className="w-44"
                  disabled={pending}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NEW">Новая</SelectItem>
                  <SelectItem value="QUALIFIED">Квалифицирована</SelectItem>
                  <SelectItem value="CONVERTED">Конвертирована</SelectItem>
                  <SelectItem value="LOST">Отклонена</SelectItem>
                </SelectContent>
              </Select>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        {lead.message && (
          <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{lead.message}</p>
        )}
        <div className="mt-2 flex flex-col gap-1 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {lead.email &&
              (emailHref(lead.email) ? (
                <a href={emailHref(lead.email)!} className="font-mono [overflow-wrap:anywhere]">
                  <Mail className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                  {lead.email}
                </a>
              ) : (
                <span className="font-mono [overflow-wrap:anywhere]">
                  <Mail className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                  {lead.email}
                </span>
              ))}
            {lead.phone &&
              (telHref(lead.phone) ? (
                <a href={telHref(lead.phone)!} className="font-mono [overflow-wrap:anywhere]">
                  <Phone className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                  {lead.phone}
                </a>
              ) : (
                <span className="font-mono [overflow-wrap:anywhere]">
                  <Phone className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                  {lead.phone}
                </span>
              ))}
            {lead.telegram &&
              (telegramHref(lead.telegram) ? (
                // Без открытия в новой вкладке: гейт #170 пинает blank-переход
                // за <WebsiteLink>, а переход в той же вкладке и безопаснее
                // (нет tabnabbing).
                <a href={telegramHref(lead.telegram)!} className="font-mono [overflow-wrap:anywhere]">
                  <Send className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                  {lead.telegram}
                </a>
              ) : (
                <span className="font-mono [overflow-wrap:anywhere]">
                  <Send className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                  {lead.telegram}
                </span>
              ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {lead.deal && (
              <Link href={`/deals/${lead.deal.id}`} className="flex items-center gap-1 hover:text-foreground">
                <Handshake className="h-3.5 w-3.5" aria-hidden />
                Сделка: {lead.deal.title}
              </Link>
            )}
            {lead.contact && (
              <Link href={`/contacts/${lead.contact.id}`} className="flex items-center gap-1 hover:text-foreground">
                <User className="h-3.5 w-3.5" aria-hidden />
                Контакт: {lead.contact.firstName} {lead.contact.lastName}
              </Link>
            )}
            {meta.formSlug && <span className="font-mono">форма: /{meta.formSlug}</span>}
          </div>
          {extra.length > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
              {extra.map(([key, value]) => (
                <span key={key} className="[overflow-wrap:anywhere]">
                  {key}: {typeof value === "string" ? value : String(value ?? "")}
                </span>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
