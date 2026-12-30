"use client"

import { useState } from "react"
import Link from "next/link"
import { trpc } from "@/lib/trpc/client"
import { QueryError } from "@/components/query-error"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { RecordCardTitle } from "@/components/record-card-title"
import { ListPagination } from "@/components/list-pagination"
import { LIST_PAGE_DEFAULT } from "@/lib/list-limits"
import { StatusBadge } from "@/components/status-badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Inbox, Mail, Phone, Plus, Send, Handshake, User, UserPlus } from "lucide-react"
import { format } from "date-fns"
import { ru } from "date-fns/locale"
import { toast } from "sonner"
import { leadStatusLabels } from "@/lib/labels"
import { usePermissions } from "@/lib/use-permissions"
import type { RouterOutputs } from "@/server/routers/_app"

type Lead = RouterOutputs["leads"]["getAll"]["items"][number]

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
  fieldsTruncated?: boolean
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
  const [skip, setSkip] = useState(0)
  // Входящий поток растёт без предела, поэтому страница ограничена явно (W4),
  // а счётчик показывает все подходящие заявки, а не экран.
  const { data, isLoading, isError, refetch } = trpc.leads.getAll.useQuery({
    take: LIST_PAGE_DEFAULT,
    skip,
  })
  const leads = data?.items ?? []
  const total = data?.total ?? 0
  const [intakeOpen, setIntakeOpen] = useState(false)
  const [draft, setDraft] = useState({ name: "", email: "", phone: "", telegram: "", message: "" })
  const setStatus = trpc.leads.setStatus.useMutation({
    onSuccess: (updated) => {
      utils.leads.getAll.invalidate()
      toast.success(`Статус заявки: ${leadStatusLabels[updated.status] ?? updated.status}`)
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })
  const createLead = trpc.leads.create.useMutation({
    onSuccess: () => {
      utils.leads.getAll.invalidate()
      // Новая заявка — на первой странице; с третьей её не видно.
      setSkip(0)
      setIntakeOpen(false)
      setDraft({ name: "", email: "", phone: "", telegram: "", message: "" })
      toast.success("Заявка добавлена")
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })
  const convertLead = trpc.leads.convert.useMutation({
    onSuccess: (lead) => {
      // Контакт и сделка появляются в чужих списках — инвалидировать только
      // заявки означало бы «на /deals новой сделки нет, пока не перезагрузишь».
      utils.leads.getAll.invalidate()
      utils.contacts.getAll.invalidate()
      utils.deals.getAll.invalidate()
      utils.analytics.getSummary.invalidate()
      const name = lead.contact?.firstName ?? "контакт"
      toast.success(`Заявка конвертирована: ${name} и сделка созданы`)
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    createLead.mutate(draft)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Заявки</h1>
          <p className="text-muted-foreground">Обращения с сайтов, доставленные вебхуком verso</p>
        </div>
        {canWrite && (
          <Button variant="outline" onClick={() => setIntakeOpen(true)}>
            <Plus className="mr-2 h-4 w-4" aria-hidden />
            Добавить заявку
          </Button>
        )}
      </div>

      <Dialog open={intakeOpen} onOpenChange={setIntakeOpen}>
        <DialogContent>
          <form onSubmit={handleSubmit}>
            <DialogHeader>
              <DialogTitle>Добавить заявку</DialogTitle>
              <DialogDescription>
                Ручная заявка: то, что пришло не через форму verso, а письмом или звонком
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 py-4">
              <div className="grid gap-2">
                <Label htmlFor="lead-new-name">Имя</Label>
                <Input
                  id="lead-new-name"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor="lead-new-email">Email</Label>
                  <Input
                    id="lead-new-email"
                    type="email"
                    value={draft.email}
                    onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="lead-new-phone">Телефон</Label>
                  <Input
                    id="lead-new-phone"
                    value={draft.phone}
                    onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                  />
                </div>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="lead-new-telegram">Telegram</Label>
                <Input
                  id="lead-new-telegram"
                  value={draft.telegram}
                  onChange={(e) => setDraft({ ...draft, telegram: e.target.value })}
                  placeholder="@username"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="lead-new-message">Сообщение</Label>
                <Textarea
                  id="lead-new-message"
                  value={draft.message}
                  onChange={(e) => setDraft({ ...draft, message: e.target.value })}
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="submit" disabled={createLead.isPending}>
                {createLead.isPending ? "Добавление…" : "Добавить"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {isLoading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Загрузка…</p>
      ) : isError ? (
        <QueryError subject="заявки" onRetry={refetch} />
      ) : (
        <div className="space-y-3">
          {leads.length === 0 && (
            <div className="space-y-3 py-6 text-center">
              <p className="text-sm text-muted-foreground">
                Заявок пока нет — они появятся, когда verso доставит первую заявку
              </p>
              {canWrite && (
                <Button variant="outline" onClick={() => setIntakeOpen(true)}>
                  <Plus className="mr-2 h-4 w-4" aria-hidden />
                  Добавить заявку вручную
                </Button>
              )}
            </div>
          )}
          {leads.map((lead, index) => (
            <LeadCard
              key={lead.id}
              lead={lead}
              index={index}
              canWrite={canWrite}
              pending={setStatus.isPending}
              converting={convertLead.isPending}
              onStatus={(status) => setStatus.mutate({ id: lead.id, status: status as Lead["status"] })}
              onConvert={() => convertLead.mutate({ id: lead.id })}
            />
          ))}
          <ListPagination label="заявок" total={total} take={LIST_PAGE_DEFAULT} skip={skip} onPage={setSkip} />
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
  converting,
  onStatus,
  onConvert,
}: {
  lead: Lead
  index: number
  canWrite: boolean
  pending: boolean
  converting: boolean
  onStatus: (status: string) => void
  onConvert: () => void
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
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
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
                  disabled={
                    pending ||
                    (lead.status === "CONVERTED" && Boolean(lead.contactId || lead.dealId))
                  }
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NEW">Новая</SelectItem>
                  <SelectItem value="QUALIFIED">Квалифицирована</SelectItem>
                  {/* CONVERTED ставится только кнопкой «В сделку»: он означает
                      живые contactId/dealId, а не пожелание менеджера. */}
                  <SelectItem value="CONVERTED" disabled>Конвертирована</SelectItem>
                  <SelectItem value="LOST">Отклонена</SelectItem>
                </SelectContent>
              </Select>
            )}
            {canWrite && (lead.status === "NEW" || lead.status === "QUALIFIED") && (
              <Button
                size="sm"
                variant="outline"
                onClick={onConvert}
                disabled={converting}
              >
                <UserPlus className="h-3.5 w-3.5" aria-hidden />
                В сделку
                {/* Доступное имя строится из содержимого, а не из aria-label: имя
                    «Конвертировать заявку …» не содержит видимого «В сделку» — это
                    нарушение WCAG 2.5.3 (serious), и axe ловит его на живом экране:
                    скан /leads в e2e/a11y.spec.ts опирается на seeded-анкер. */}
                <span className="sr-only"> — заявку «{title}» в контакт и сделку</span>
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        {meta.fieldsTruncated === true && (
          <p className="mb-2 text-xs text-muted-foreground">
            При сохранении часть текста сокращена до лимитов CRM.
          </p>
        )}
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
