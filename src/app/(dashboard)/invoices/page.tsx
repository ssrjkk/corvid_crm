"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Plus, ReceiptText, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { trpc } from "@/lib/trpc/client"
import { QueryError } from "@/components/query-error"
import { usePermissions } from "@/lib/use-permissions"
import { formatDateOnly, formatMoney, isPastDateOnly, isoLocalDay } from "@/lib/labels"
import type { CurrencyTotal } from "@/lib/currency"
import { invoiceTotal } from "@/lib/money"
import { LIST_PAGE_DEFAULT, PICKER_INPUT } from "@/lib/list-limits"
import { ListPagination } from "@/components/list-pagination"
import { StatusBadge } from "@/components/status-badge"
import { ConfirmDelete } from "@/components/confirm-delete"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"

// Бейдж статуса — единый <StatusBadge kind="invoice"> (семантика в @/lib/labels.ts).

type ItemDraft = { name: string; qty: string; price: string }

const emptyItem: ItemDraft = { name: "", qty: "1", price: "" }

/**
 * Пока сводка не приехала (или запрос упал), карточка показывает прочерк, а не
 «0 ₽»: ноль — это ответ «счетов нет», а не «данных ещё нет».
 */
function PendingMoney() {
  return <div className="text-2xl font-bold tabular-nums text-muted-foreground">—</div>
}

function CreateInvoiceDialog({ onCreated }: { onCreated: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [companyId, setCompanyId] = useState("none")
  const [contactId, setContactId] = useState("none")
  const [dealId, setDealId] = useState("none")
  const [dueDate, setDueDate] = useState("")
  const [currency, setCurrency] = useState("RUB")
  const [note, setNote] = useState("")
  const [items, setItems] = useState<ItemDraft[]>([{ ...emptyItem }])

  // Справочники диалога берутся потолком пикера (W4): полный Company/Contact/Deal
  // массив в бандл страницы не кладут ни один из трёх запросов.
  const { data: companyPage, isError: companiesFailed, refetch: refetchCompanies } =
    trpc.companies.getAll.useQuery(PICKER_INPUT)
  const { data: contactPage, isError: contactsFailed, refetch: refetchContacts } =
    trpc.contacts.getAll.useQuery(PICKER_INPUT)
  const { data: dealPage, isError: dealsFailed, refetch: refetchDeals } =
    trpc.deals.getAll.useQuery(PICKER_INPUT)
  const companies = companyPage?.items ?? []
  const contacts = contactPage?.items ?? []
  const deals = dealPage?.items ?? []
  // Select-ы диалога пустые и при «нет данных», и при сбое запроса — второе
  // надо отличать: без привязки счёт создастся кривым, а подсказки не будет.
  const failedLookups = [
    companiesFailed ? "компании" : null,
    contactsFailed ? "контакты" : null,
    dealsFailed ? "сделки" : null,
  ].filter((value): value is string => value !== null)

  // Живая сумма черновика — из той же арифметики, что и сохранённый итог (W4):
  // «Итого» в диалоге и «Итого» в списке обязаны сходиться до копейки.
  const total = invoiceTotal(
    items.map((item) => ({ qty: Number(item.qty) || 0, price: Number(item.price) || 0 })),
  )

  const create = trpc.invoices.create.useMutation({
    onSuccess: async () => {
      await onCreated()
      toast.success("Счёт создан")
      setOpen(false)
      setItems([{ ...emptyItem }])
      setNote("")
      setDueDate("")
    },
    onError: (error) => toast.error(error.message),
  })

  const updateItem = (index: number, patch: Partial<ItemDraft>) => {
    setItems((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (create.isPending) return
    const validItems = items
      .filter((item) => item.name.trim() !== "")
      .map((item) => ({
        name: item.name,
        qty: Number(item.qty) || 1,
        price: Number(item.price) || 0,
      }))
    if (validItems.length === 0) {
      toast.error("Добавьте хотя бы одну позицию")
      return
    }
    create.mutate({
      companyId: companyId === "none" ? undefined : companyId,
      contactId: contactId === "none" ? undefined : contactId,
      dealId: dealId === "none" ? undefined : dealId,
      dueDate: dueDate || undefined,
      currency,
      note: note || undefined,
      items: validItems,
    })
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>
        <Plus className="mr-2 h-4 w-4" />
        Новый счёт
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Новый счёт</DialogTitle>
            <DialogDescription>Номер присваивается автоматически (INV-0001…)</DialogDescription>
          </DialogHeader>

          {failedLookups.length > 0 && (
            <QueryError
              subject="справочники"
              detail={`Не загрузились: ${failedLookups.join(", ")}. Привязать счёт к ним не получится.`}
              onRetry={() => {
                refetchCompanies()
                refetchContacts()
                refetchDeals()
              }}
            />
          )}

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="grid gap-2">
              <Label htmlFor="invoice-company">Компания</Label>
              <Select
                value={companyId}
                onValueChange={(v: string) => setCompanyId(v)}
                items={{ none: "Без компании", ...Object.fromEntries(companies.map((c) => [c.id, c.name])) }}
              >
                <SelectTrigger id="invoice-company" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Без компании</SelectItem>
                  {companies.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="invoice-contact">Контакт</Label>
              <Select
                value={contactId}
                onValueChange={(v: string) => setContactId(v)}
                items={{ none: "Без контакта", ...Object.fromEntries(contacts.map((c) => [c.id, `${c.firstName} ${c.lastName}`])) }}
              >
                <SelectTrigger id="invoice-contact" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Без контакта</SelectItem>
                  {contacts.map((c) => <SelectItem key={c.id} value={c.id}>{c.firstName} {c.lastName}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="invoice-deal">Сделка</Label>
              <Select
                value={dealId}
                onValueChange={(v: string) => setDealId(v)}
                items={{ none: "Без сделки", ...Object.fromEntries(deals.map((d) => [d.id, d.title])) }}
              >
                <SelectTrigger id="invoice-deal" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Без сделки</SelectItem>
                  {deals.map((d) => <SelectItem key={d.id} value={d.id}>{d.title}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2">
            {/* Не <label for=…>: «Позиции счёта» подписывает группу строк, а не
                первое поле — иначе имя одной строки получает все поля сразу. */}
            <Label id="invoice-items">Позиции счёта</Label>
            <div className="space-y-2" role="group" aria-labelledby="invoice-items">
              {items.map((item, index) => (
                <div
                  key={index}
                  className="grid gap-2 rounded-lg border p-2 sm:flex sm:items-center sm:border-0 sm:p-0"
                >
                  <Input
                    id={`invoice-line-item-${index}`}
                    placeholder="Наименование работ"
                    aria-label={`Наименование работ — позиция ${index + 1}`}
                    value={item.name}
                    onChange={(e) => updateItem(index, { name: e.target.value })}
                    className="sm:flex-1"
                  />
                  <div className="flex items-center gap-2">
                    <Input
                      type="number" min="0" step="0.01" placeholder="Кол-во"
                      aria-label={`Количество — позиция ${index + 1}`}
                      value={item.qty}
                      onChange={(e) => updateItem(index, { qty: e.target.value })}
                      className="w-20 sm:w-24"
                    />
                    <Input
                      type="number" min="0" step="0.01" placeholder="Цена"
                      aria-label={`Цена — позиция ${index + 1}`}
                      value={item.price}
                      onChange={(e) => updateItem(index, { price: e.target.value })}
                      className="min-w-0 flex-1 sm:w-32 sm:flex-none"
                    />
                    <Button
                      type="button" variant="ghost" size="icon" aria-label={`Удалить позицию ${index + 1}`}
                      disabled={items.length === 1}
                      onClick={() => setItems((current) => current.filter((_, i) => i !== index))}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => setItems((c) => [...c, { ...emptyItem }])}>
              <Plus className="mr-2 h-4 w-4" />
              Добавить позицию
            </Button>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="grid gap-2">
              <Label htmlFor="invoice-due-date">Срок оплаты</Label>
              <Input id="invoice-due-date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="invoice-currency">Валюта</Label>
              <Select
                value={currency}
                onValueChange={(v: string) => setCurrency(v)}
                items={{ RUB: "RUB", USD: "USD", EUR: "EUR" }}
              >
                <SelectTrigger id="invoice-currency" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="RUB">RUB</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                  <SelectItem value="EUR">EUR</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid items-end gap-2">
              <div className="text-right text-lg font-semibold tabular-nums">
                Итого: {formatMoney(total, currency)}
              </div>
            </div>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="invoice-comment">Комментарий</Label>
            <Textarea id="invoice-comment" value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Условия оплаты, реквизиты…" />
          </div>

          <DialogFooter>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? "Создание…" : "Создать счёт"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function InvoicesPage() {
  const { canWrite, canDelete } = usePermissions()
  const [skip, setSkip] = useState(0)
  // Список — страница (W4), сводка — по всей таблице: иначе карточка
  // «Выставлено» считала бы только экран.
  const { data, isLoading, isError, refetch } = trpc.invoices.getAll.useQuery({
    take: LIST_PAGE_DEFAULT,
    skip,
  })

  // Date.now() нестабилен при prerender (Next 16) — вычисляем строго после монтирования.
  // setState-in-effect здесь осознанный: useSyncExternalStore не подходит для времени.
  const [now, setNow] = useState<number | null>(null)
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setNow(Date.now()), [])

  // Просрочка считается по тому же дню, что и подсветка строки: `isPastDateOnly`
  // истинна ровно когда канонический день счёта раньше локального дня `now`.
  const overdueBefore = now === null ? undefined : isoLocalDay(new Date(now))
  const {
    data: summary,
    isError: summaryFailed,
    refetch: refetchSummary,
  } = trpc.invoices.summary.useQuery(
    overdueBefore ? { overdueBefore } : {},
    { enabled: overdueBefore !== undefined },
  )
  const invoices = data?.items ?? []
  const total = data?.total ?? 0
  const utils = trpc.useUtils()
  const invalidateInvoices = async (id?: string) => {
    await Promise.all([
      utils.invoices.getById.invalidate(id ? { id } : undefined),
      utils.invoices.getAll.invalidate(),
      utils.invoices.summary.invalidate(),
    ])
  }
  const updateStatus = trpc.invoices.updateStatus.useMutation({
    onSuccess: async (_invoice, { id }) => {
      await invalidateInvoices(id)
      toast.success("Статус счёта обновлён")
    },
    onError: (error) => toast.error(error.message),
  })
  const remove = trpc.invoices.delete.useMutation({
    onSuccess: async (_invoice, { id }) => {
      await invalidateInvoices(id)
      toast.success("Счёт удалён")
    },
    onError: (error) => toast.error(error.message),
  })
  const mutationPending = updateStatus.isPending || remove.isPending

  // Валюты не смешиваются (V29): сводки группируются по коду валюты,
  // основная (большая) сумма — первой строкой.
  const moneyLines = (
    totals: CurrencyTotal[],
    tone?: string
  ) =>
    totals.length === 0 ? (
      <div className={`text-2xl font-bold tabular-nums ${tone ?? ""}`}>{formatMoney(0)}</div>
    ) : (
      totals.map(({ currency, total }, index) => (
        <div
          key={currency}
          className={
            index === 0
              ? `text-2xl font-bold tabular-nums ${tone ?? ""}`
              : "text-base font-semibold text-muted-foreground tabular-nums"
          }
        >
          {formatMoney(total, currency)}
        </div>
      ))
    )

  // Просроченных строк на экране может быть меньше, чем в карточке: карточка
  // считает всю таблицу, экран — только эту страницу.
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Счета</h1>
          <p className="text-muted-foreground">Выставление счетов и оплата по проектам</p>
        </div>
        {canWrite && (
          <CreateInvoiceDialog
            onCreated={async () => {
              await invalidateInvoices()
              // Новый счёт — на первой странице; с третьей его не видно.
              setSkip(0)
            }}
          />
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium sm:text-sm">Выставлено</CardTitle>
            <ReceiptText className="text-muted-foreground h-4 w-4" />
          </CardHeader>
          <CardContent>{summary ? moneyLines(summary.issued) : <PendingMoney />}</CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium sm:text-sm">Получено</CardTitle>
          </CardHeader>
          <CardContent>
            {summary
              ? moneyLines(summary.received, "text-emerald-600 dark:text-emerald-400")
              : <PendingMoney />}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium sm:text-sm">Просрочено</CardTitle>
          </CardHeader>
          <CardContent>
            {summary ? (
              <div className="text-2xl font-bold tabular-nums text-destructive">
                {summary.overdue}
              </div>
            ) : (
              <PendingMoney />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium sm:text-sm">Всего счетов</CardTitle>
          </CardHeader>
          <CardContent>
            {/* Счётчик — вся подходящая выборка, а не экран (W4). */}
            <div className="text-2xl font-bold tabular-nums">{isLoading ? "—" : total}</div>
          </CardContent>
        </Card>
      </div>

      {summaryFailed && (
        <QueryError subject="сводка счетов" onRetry={refetchSummary} />
      )}

      <Card>
        <CardContent className="pt-6">
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Загрузка счетов…</p>
          ) : isError ? (
            <QueryError subject="счета" onRetry={refetch} />
          ) : invoices.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Счетов пока нет — создайте первый счёт кнопкой «Новый счёт»
            </p>
          ) : (
            <div className="space-y-2">
              {invoices.map((inv) => {
                const isOverdue =
                  now !== null &&
                  inv.status === "SENT" &&
                  isPastDateOnly(inv.dueDate, new Date(now))
                return (
                  <div
                    key={inv.id}
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 ${isOverdue ? "border-destructive/30 bg-destructive/10" : ""}`}
                  >
                    <div className="min-w-0">
                      <Link
                        href={`/invoices/${inv.id}`}
                        className="font-medium [overflow-wrap:anywhere] hover:underline max-md:inline-block max-md:py-3"
                      >
                        {inv.number}
                      </Link>
                      <div className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {inv.status === "DRAFT"
                          ? [inv.company?.name, inv.contact ? `${inv.contact.firstName} ${inv.contact.lastName ?? ""}`.trim() : null].filter(Boolean).join(" · ") || "Без клиента"
                          : inv.clientNameSnapshot ?? "Без клиента"}
                        {inv.dueDate ? ` · до ${formatDateOnly(inv.dueDate)}` : ""}
                      </div>
                    </div>
                    <div className="text-right font-semibold tabular-nums">
                      {formatMoney(inv.total, inv.currency)}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge kind="invoice" status={inv.status} />
                      {canWrite && inv.status === "DRAFT" && (
                        <Button size="sm" variant="outline" disabled={mutationPending} onClick={() => updateStatus.mutate({ id: inv.id, status: "SENT" })}>
                          Выставить
                        </Button>
                      )}
                      {canWrite && (inv.status === "DRAFT" || inv.status === "SENT") && (
                        <>
                          <Button size="sm" variant="outline" disabled={mutationPending} onClick={() => updateStatus.mutate({ id: inv.id, status: "PAID" })}>
                            Отметить оплаченным
                          </Button>
                          <Button size="sm" variant="ghost" disabled={mutationPending} onClick={() => updateStatus.mutate({ id: inv.id, status: "CANCELLED" })}>
                            Отменить счёт
                          </Button>
                        </>
                      )}
                      {canDelete && inv.status === "DRAFT" && (
                        <ConfirmDelete
                          subject="черновик счёта"
                          name={inv.number}
                          detail="Позиции счёта будут удалены вместе с ним. Номер не будет использован повторно."
                          onConfirm={() => {
                            if (!mutationPending) remove.mutate({ id: inv.id })
                          }}
                          isPending={mutationPending}
                          size="icon"
                          ariaLabel={`Удалить ${inv.number}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </ConfirmDelete>
                      )}
                    </div>
                  </div>
                )
              })}
              <ListPagination label="счетов" total={total} take={LIST_PAGE_DEFAULT} skip={skip} onPage={setSkip} />
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
