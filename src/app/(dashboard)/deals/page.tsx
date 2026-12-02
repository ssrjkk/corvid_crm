"use client"

import { useState } from "react"
import { trpc } from "@/lib/trpc/client"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { RecordCardTitle } from "@/components/record-card-title"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { FilterSheet } from "@/components/filter-sheet"
import { ConfirmDelete } from "@/components/confirm-delete"
import { Plus, Trash2, CheckCircle, XCircle, Download } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { StatusBadge } from "@/components/status-badge"
import { QueryError } from "@/components/query-error"
import { ListPagination } from "@/components/list-pagination"
import { saveCsvText } from "@/lib/csv"
import { formatMoney, localDayBounds } from "@/lib/labels"
import { EXPORT_ROW_MAX, LIST_PAGE_DEFAULT } from "@/lib/list-limits"
import { usePermissions } from "@/lib/use-permissions"
import { CustomFieldsEditor, collectCustomFields, type CustomFieldValues } from "@/components/custom-fields-editor"

export default function DealsPage() {
  const { canWrite, canDelete } = usePermissions()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState("")
  const [value, setValue] = useState("")
  const [customValues, setCustomValues] = useState<CustomFieldValues>({})
  const [statusFilter, setStatusFilter] = useState("ALL")
  const [dateFrom, setDateFrom] = useState("")
  const [dateTo, setDateTo] = useState("")
  const [amountFrom, setAmountFrom] = useState("")
  const [amountTo, setAmountTo] = useState("")
  const [skip, setSkip] = useState(0)

  const utils = trpc.useUtils()
  // Фильтры уезжают на сервер (W4): `deals` — одна страница, а не весь массив,
  // поэтому `useMemo`-фильтрация осталась бы правдой только про первые 50 строк.
  // Смена любого фильтра сбрасывает страницу: иначе «вторая страница» относится
  // к выбору, которого на экране уже нет.
  const dayBounds = localDayBounds(dateFrom, dateTo)
  const listInput = {
    take: LIST_PAGE_DEFAULT,
    skip,
    ...(statusFilter === "ALL" ? {} : { status: statusFilter as "OPEN" | "WON" | "LOST" }),
    ...dayBounds,
    ...(amountFrom ? { amountGte: Number(amountFrom) } : {}),
    ...(amountTo ? { amountLte: Number(amountTo) } : {}),
  }
  const { data, isLoading, isError, refetch } = trpc.deals.getAll.useQuery(listInput)
  const deals = data?.items ?? []
  const total = data?.total ?? 0
  const createDeal = trpc.deals.create.useMutation({
    onSuccess: () => {
      utils.deals.getAll.invalidate()
      // Новая сделка — на первой странице; с третьей её не видно.
      setSkip(0)
      setOpen(false)
      setTitle("")
      setValue("")
      setCustomValues({})
      toast.success("Сделка создана")
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })
  const updateStatus = trpc.deals.updateStatus.useMutation({
    onSuccess: () => {
      utils.deals.getAll.invalidate()
      toast.success("Статус сделки обновлен")
    },
  })
  const deleteDeal = trpc.deals.delete.useMutation({
    onSuccess: () => {
      utils.deals.getAll.invalidate()
      toast.success("Сделка удалена")
    },
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    createDeal.mutate({
      title,
      value: value ? Number(value) : undefined,
      fields: collectCustomFields(customValues),
    })
  }

  // Бейдж статуса — единый <StatusBadge kind="deal"> (семантика в @/lib/labels.ts).

  const activeFilterCount = [
    statusFilter !== "ALL",
    Boolean(dateFrom),
    Boolean(dateTo),
    Boolean(amountFrom),
    Boolean(amountTo),
  ].filter(Boolean).length

  const resetFilters = () => {
    setStatusFilter("ALL")
    setDateFrom("")
    setDateTo("")
    setAmountFrom("")
    setAmountTo("")
    setSkip(0)
  }

  // Выгрузку строит сервер: на экране только страница, а в файле обязаны быть все
  // подходящие строки. `truncated` показывается прямо в тосте — молча отдать
  // 2000 строк из 10 000 за «весь экспорт» значит соврать в файле.
  const exportCsv = async () => {
    if (isLoading || isError) {
      toast.error("Сделки не загрузились — экспортировать нечего")
      return
    }
    try {
      const file = await utils.deals.exportCsv.fetch({
        ...(statusFilter === "ALL" ? {} : { status: statusFilter as "OPEN" | "WON" | "LOST" }),
        ...dayBounds,
        ...(amountFrom ? { amountGte: Number(amountFrom) } : {}),
        ...(amountTo ? { amountLte: Number(amountTo) } : {}),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      })
      saveCsvText(file.filename, file.csv)
      toast.success(
        file.truncated
          ? `Выгружено ${file.rowCount} из ${file.total} строк — потолок выгрузки ${EXPORT_ROW_MAX}`
          : `CSV экспортирован: ${file.rowCount} строк`,
      )
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Не удалось выгрузить CSV")
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Сделки</h1>
          <p className="text-muted-foreground">Управление сделками и заказами</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={exportCsv}>
            <Download className="mr-2 h-4 w-4" />
            CSV
          </Button>
          <FilterSheet activeCount={activeFilterCount} onReset={resetFilters}>
            <div className="grid gap-2">
              <Label htmlFor="deals-status-filter">Статус</Label>
              <Select
                value={statusFilter}
                onValueChange={(next: string) => {
                  setStatusFilter(next)
                  setSkip(0)
                }}
                items={{
                  ALL: "Все статусы",
                  OPEN: "Открыта",
                  WON: "Выиграна",
                  LOST: "Проиграна",
                }}
              >
                <SelectTrigger id="deals-status-filter" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">Все статусы</SelectItem>
                  <SelectItem value="OPEN">Открыта</SelectItem>
                  <SelectItem value="WON">Выиграна</SelectItem>
                  <SelectItem value="LOST">Проиграна</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="deals-date-from">Создана с</Label>
                <Input
                  id="deals-date-from"
                  type="date"
                  value={dateFrom}
                  onChange={(event) => {
                    setDateFrom(event.target.value)
                    setSkip(0)
                  }}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="deals-date-to">Создана по</Label>
                <Input
                  id="deals-date-to"
                  type="date"
                  value={dateTo}
                  onChange={(event) => {
                    setDateTo(event.target.value)
                    setSkip(0)
                  }}
                />
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="deals-amount-from">Сумма от</Label>
                <Input
                  id="deals-amount-from"
                  type="number"
                  min="0"
                  value={amountFrom}
                  onChange={(event) => {
                    setAmountFrom(event.target.value)
                    setSkip(0)
                  }}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="deals-amount-to">Сумма до</Label>
                <Input
                  id="deals-amount-to"
                  type="number"
                  min="0"
                  value={amountTo}
                  onChange={(event) => {
                    setAmountTo(event.target.value)
                    setSkip(0)
                  }}
                />
              </div>
            </div>
          </FilterSheet>
          <Dialog open={open} onOpenChange={setOpen}>
          {canWrite && (
            <DialogTrigger render={<Button />}>
              <Plus className="mr-2 h-4 w-4" />
              Новая сделка
            </DialogTrigger>
          )}
          <DialogContent>
            <form onSubmit={handleSubmit}>
              <DialogHeader>
                <DialogTitle>Создать сделку</DialogTitle>
                <DialogDescription>Добавьте новую сделку</DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-4">
                <div className="grid gap-2">
                  <Label htmlFor="title">Название *</Label>
                  <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} required />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="value">Сумма (₽)</Label>
                  <Input id="value" type="number" value={value} onChange={(e) => setValue(e.target.value)} />
                </div>
                <CustomFieldsEditor entityType="DEAL" values={customValues} onChange={setCustomValues} />
              </div>
              <DialogFooter>
                <Button type="submit" disabled={createDeal.isPending}>
                  {createDeal.isPending ? "Создание..." : "Создать"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        </div>
      </div>

      {isLoading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Загрузка сделок…</p>
      ) : isError ? (
        <QueryError subject="сделки" onRetry={refetch} />
      ) : (
        <>
          {deals.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {activeFilterCount > 0
                ? "Нет сделок по выбранным фильтрам"
                : "Сделок пока нет — создайте первую"}
            </p>
          )}
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {deals.map((deal) => (
            <Card key={deal.id} className="min-w-0 transition-colors hover:border-primary/40">
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <RecordCardTitle text={deal.title} href={`/deals/${deal.id}`} />
                  <StatusBadge kind="deal" status={deal.status} />
                </div>
              </CardHeader>
              <CardContent className="space-y-2">
                <div className="text-2xl font-bold tabular-nums">
                  {formatMoney(deal.value, deal.currency)}
                </div>
                {deal.company && (
                  <div className="text-sm text-muted-foreground">{deal.company.name}</div>
                )}
                {deal.contact && (
                  <div className="text-sm text-muted-foreground">
                    {deal.contact.firstName} {deal.contact.lastName}
                  </div>
                )}
                {deal.stage && (
                  <Badge variant="outline" className="max-w-full gap-1.5">
                    <span
                      aria-hidden
                      className="h-2 w-2 shrink-0 rounded-full bg-muted-foreground"
                      style={deal.stage.color ? { backgroundColor: deal.stage.color } : undefined}
                    />
                    <span title={deal.stage.name} className="min-w-0 truncate">{deal.stage.name}</span>
                  </Badge>
                )}
                {canWrite && deal.status === "OPEN" && (
                  <div className="flex gap-2 pt-2">
                    <Button size="sm" variant="outline" onClick={() => updateStatus.mutate({ id: deal.id, status: "WON" })} disabled={updateStatus.isPending}><CheckCircle className="mr-1 h-3 w-3" />Выиграна</Button>
                    <Button size="sm" variant="outline" onClick={() => updateStatus.mutate({ id: deal.id, status: "LOST" })} disabled={updateStatus.isPending}><XCircle className="mr-1 h-3 w-3" />Проиграна</Button>
                  </div>
                )}
                {canDelete && (
                  <ConfirmDelete
                    subject="сделку"
                    name={deal.title}
                    ariaLabel={`Удалить сделку ${deal.title}`}
                    detail="Задачи, активности и счета потеряют привязку к сделке, а её проект и значения кастомных полей будут удалены."
                    onConfirm={() => deleteDeal.mutate({ id: deal.id })}
                    isPending={deleteDeal.isPending}
                  >
                    <Trash2 className="mr-1 h-3 w-3" />
                    Удалить
                  </ConfirmDelete>
                )}
              </CardContent>
            </Card>
          ))}
          </div>
          <ListPagination label="сделок" total={total} take={LIST_PAGE_DEFAULT} skip={skip} onPage={setSkip} />
        </>
      )}
    </div>
  )
}
