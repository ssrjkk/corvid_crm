"use client"

import { useState } from "react"
import { trpc } from "@/lib/trpc/client"
import { QueryError } from "@/components/query-error"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { RecordCardTitle } from "@/components/record-card-title"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { FilterSheet } from "@/components/filter-sheet"
import { StatusBadge } from "@/components/status-badge"
import { Plus, Calendar, FolderKanban, Download, Trash2 } from "lucide-react"
import { ConfirmDelete } from "@/components/confirm-delete"
import { format } from "date-fns"
import { ru } from "date-fns/locale"
import { toast } from "sonner"
import { usePermissions } from "@/lib/use-permissions"
import { saveCsvText } from "@/lib/csv"
import { projectStatusLabels, dateOnlyAnchor, isoDateOnly } from "@/lib/labels"
import { EXPORT_ROW_MAX, LIST_PAGE_DEFAULT, PICKER_INPUT } from "@/lib/list-limits"
import { ListPagination } from "@/components/list-pagination"

export default function ProjectsPage() {
  const { canWrite, canDelete } = usePermissions()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [dealId, setDealId] = useState("")
  const [deadline, setDeadline] = useState("")
  const [statusFilter, setStatusFilter] = useState("ALL")
  const [deadlineFrom, setDeadlineFrom] = useState("")
  const [deadlineTo, setDeadlineTo] = useState("")
  const [skip, setSkip] = useState(0)

  const utils = trpc.useUtils()
  // Фильтры уходят на сервер (W4): сравнение дедлайна идёт по каноническому
  // date-only дню — ровно так же, как его печатает `isoDateOnly` на карточке.
  const listInput = {
    take: LIST_PAGE_DEFAULT,
    skip,
    ...(statusFilter === "ALL" ? {} : { status: statusFilter as "PLANNING" | "IN_PROGRESS" | "REVIEW" | "COMPLETED" | "ON_HOLD" | "CANCELLED" }),
    ...(deadlineFrom ? { deadlineFrom } : {}),
    ...(deadlineTo ? { deadlineTo } : {}),
  }
  const { data, isLoading, isError, refetch } = trpc.projects.getAll.useQuery(listInput)
  const projects = data?.items ?? []
  const total = data?.total ?? 0
  const { data: dealPage, isError: dealsFailed, refetch: refetchDeals } =
    trpc.deals.getAll.useQuery(PICKER_INPUT)
  const deals = dealPage?.items ?? []
  const createProject = trpc.projects.create.useMutation({
    onSuccess: () => {
      utils.projects.getAll.invalidate()
      // Новый проект — на первой странице; с третьей его не видно.
      setSkip(0)
      setOpen(false)
      setName("")
      setDescription("")
      setDealId("")
      setDeadline("")
      toast.success("Проект создан")
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    createProject.mutate({
      name,
      description: description || undefined,
      dealId,
      deadline: deadline || undefined,
    })
  }

  const deleteProject = trpc.projects.delete.useMutation({
    onSuccess: () => {
      utils.projects.getAll.invalidate()
      utils.tasks.getAll.invalidate()
      toast.success("Проект удалён")
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })

  // Лейблы статуса — только projectStatusLabels из @/lib/labels.ts. Локальных копий нет.

  const activeFilterCount = [
    statusFilter !== "ALL",
    Boolean(deadlineFrom),
    Boolean(deadlineTo),
  ].filter(Boolean).length

  const resetFilters = () => {
    setStatusFilter("ALL")
    setDeadlineFrom("")
    setDeadlineTo("")
    setSkip(0)
  }

  // Выгрузку строит сервер (W4): строки за фильтрами, а не только экран.
  const exportCsv = async () => {
    try {
      const file = await utils.projects.exportCsv.fetch({
        ...(statusFilter === "ALL" ? {} : { status: statusFilter as "PLANNING" | "IN_PROGRESS" | "REVIEW" | "COMPLETED" | "ON_HOLD" | "CANCELLED" }),
        ...(deadlineFrom ? { deadlineFrom } : {}),
        ...(deadlineTo ? { deadlineTo } : {}),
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
          <h1 className="text-3xl font-bold tracking-tight">Проекты</h1>
          <p className="text-muted-foreground">Управление проектами</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={exportCsv}>
            <Download className="mr-2 h-4 w-4" />
            CSV
          </Button>
          <FilterSheet activeCount={activeFilterCount} onReset={resetFilters}>
            <div className="grid gap-2">
              <Label htmlFor="projects-status-filter">Статус</Label>
              <Select
                value={statusFilter}
                onValueChange={(next: string) => {
                  setStatusFilter(next)
                  setSkip(0)
                }}
                items={{
                  ALL: "Все статусы",
                  PLANNING: "Планирование",
                  IN_PROGRESS: "В работе",
                  REVIEW: "На проверке",
                  COMPLETED: "Завершён",
                  ON_HOLD: "Приостановлен",
                  CANCELLED: "Отменён",
                }}
              >
                <SelectTrigger id="projects-status-filter" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">Все статусы</SelectItem>
                  <SelectItem value="PLANNING">Планирование</SelectItem>
                  <SelectItem value="IN_PROGRESS">В работе</SelectItem>
                  <SelectItem value="REVIEW">На проверке</SelectItem>
                  <SelectItem value="COMPLETED">Завершён</SelectItem>
                  <SelectItem value="ON_HOLD">Приостановлен</SelectItem>
                  <SelectItem value="CANCELLED">Отменён</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="projects-deadline-from">Дедлайн с</Label>
                <Input
                  id="projects-deadline-from"
                  type="date"
                  value={deadlineFrom}
                  onChange={(event) => {
                    setDeadlineFrom(event.target.value)
                    setSkip(0)
                  }}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="projects-deadline-to">Дедлайн по</Label>
                <Input
                  id="projects-deadline-to"
                  type="date"
                  value={deadlineTo}
                  onChange={(event) => {
                    setDeadlineTo(event.target.value)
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
              Новый проект
            </DialogTrigger>
          )}
          <DialogContent>
            <form onSubmit={handleSubmit}>
              <DialogHeader>
                <DialogTitle>Создать проект</DialogTitle>
                <DialogDescription>Проект создается на основе сделки</DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-4">
                <div className="grid gap-2">
                  <Label htmlFor="name">Название *</Label>
                  <Input id="name" value={name} onChange={(e) => setName(e.target.value)} required />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="deal">Сделка *</Label>
                  <Select
                    value={dealId}
                    onValueChange={(v: string) => setDealId(v)}
                    required
                    items={Object.fromEntries(deals.map((deal) => [deal.id, deal.title]))}
                  >
                    <SelectTrigger id="deal">
                      <SelectValue placeholder="Выберите сделку" />
                    </SelectTrigger>
                    <SelectContent>
                      {deals.map((deal) => (
                        <SelectItem key={deal.id} value={deal.id}>
                          {deal.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {dealsFailed && (
                    <QueryError
                      subject="сделки"
                      detail="Без списка сделок проект создать нельзя — повторите загрузку."
                      onRetry={refetchDeals}
                    />
                  )}
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="description">Описание</Label>
                  <Textarea id="description" value={description} onChange={(e) => setDescription(e.target.value)} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="deadline">Дедлайн</Label>
                  <Input id="deadline" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
                </div>
              </div>
              <DialogFooter>
                <Button type="submit" disabled={createProject.isPending || !dealId}>
                  {createProject.isPending ? "Создание..." : "Создать"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        </div>
      </div>

      {isLoading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Загрузка…</p>
      ) : isError ? (
        <QueryError subject="проекты" onRetry={refetch} />
      ) : (
        <>
          {projects.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {activeFilterCount > 0
                ? "Нет проектов по выбранным фильтрам"
                : "Проектов пока нет — создайте первый"}
            </p>
          )}
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {projects.map((project) => (
            <Card key={project.id} className="min-w-0 transition-colors hover:border-primary/40">
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <RecordCardTitle
                    text={project.name}
                    href={`/projects/${project.id}`}
                    icon={<FolderKanban className="mt-0.5 h-5 w-5 shrink-0" />}
                  />
                  <StatusBadge kind="project" status={project.status} />
                </div>
              </CardHeader>
              <CardContent className="min-w-0 space-y-2">
                {project.description && (
                  <p className="text-sm text-muted-foreground line-clamp-2">{project.description}</p>
                )}
                {project.deal && (
                  <div className="text-sm [overflow-wrap:anywhere]">
                    <span className="text-muted-foreground">Сделка: </span>
                    {project.deal.title}
                  </div>
                )}
                <div className="flex items-center gap-4 text-sm text-muted-foreground">
                  {project.deadline && (
                    <div className="flex items-center gap-1">
                      <Calendar className="h-4 w-4" />
                      {format(dateOnlyAnchor(project.deadline), "dd MMM yyyy", { locale: ru })}
                    </div>
                  )}
                </div>
                <div className="text-xs text-muted-foreground pt-2">Задач: {project._count?.tasks || 0}</div>
                {canDelete && (
                  <ConfirmDelete
                    subject="проект"
                    name={project.name}
                    ariaLabel={`Удалить проект ${project.name}`}
                    detail="Связанные задачи останутся, но потеряют привязку к проекту."
                    onConfirm={() => deleteProject.mutate({ id: project.id })}
                    isPending={deleteProject.isPending}
                  >
                    <Trash2 className="mr-1 h-3 w-3" />
                    Удалить
                  </ConfirmDelete>
                )}
              </CardContent>
            </Card>
          ))}
          </div>
          <ListPagination label="проектов" total={total} take={LIST_PAGE_DEFAULT} skip={skip} onPage={setSkip} />
        </>
      )}
    </div>
  )
}
