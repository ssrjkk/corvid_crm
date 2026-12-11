"use client"

import { useRef, useState } from "react"
import Link from "next/link"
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
import { ConfirmDelete } from "@/components/confirm-delete"
import { TaskEditor } from "@/components/task-editor"
import { Plus, Calendar, CheckCircle2, Clock, LayoutList, Download, Trash2, UserRound } from "lucide-react"
import { format } from "date-fns"
import { ru } from "date-fns/locale"
import { toast } from "sonner"
import { usePermissions } from "@/lib/use-permissions"
import { saveCsvText } from "@/lib/csv"
import {
  dateOnlyAnchor,
  priorityLabels,
  priorityToneClass,
  statusFilterItems,
  taskStatusLabels,
} from "@/lib/labels"
import { EXPORT_ROW_MAX, LIST_PAGE_DEFAULT } from "@/lib/list-limits"
import { ListPagination } from "@/components/list-pagination"

// Метки фильтра = метки бейджа = заголовки колонок доски (taskStatusLabels).
const taskStatusOptions = statusFilterItems(taskStatusLabels)

/** Select не принимает пустое значение; «не назначен» отправляется как null. */
const UNASSIGNED = "NONE"

export default function TasksPage() {
  const { canWrite, canDelete } = usePermissions()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [dueDate, setDueDate] = useState("")
  const [statusFilter, setStatusFilter] = useState("ALL")
  const [priorityFilter, setPriorityFilter] = useState("ALL")
  const [dueFrom, setDueFrom] = useState("")
  const [dueTo, setDueTo] = useState("")
  const [assigneeId, setAssigneeId] = useState(UNASSIGNED)
  const [skip, setSkip] = useState(0)
  const [isExportingCsv, setIsExportingCsv] = useState(false)
  const exportInFlight = useRef(false)

  const utils = trpc.useUtils()
  // Исполнитель выбирается из активных сотрудников (src/server/routers/users.ts
  // → `assignable`): справочник нужен только когда форма открыта.
  const { data: directory, isError: usersFailed } = trpc.users.assignable.useQuery(undefined, {
    enabled: open,
    placeholderData: undefined,
  })
  // Фильтры уходят на сервер (W4): срок режется по каноническому date-only дню,
  // как его печатает карточка, а пустой срок из выборки выпадает и без фильтра.
  const listInput = {
    take: LIST_PAGE_DEFAULT,
    skip,
    ...(statusFilter === "ALL" ? {} : { status: statusFilter as "TODO" | "IN_PROGRESS" | "REVIEW" | "DONE" | "CANCELLED" }),
    ...(priorityFilter === "ALL" ? {} : { priority: priorityFilter as "LOW" | "MEDIUM" | "HIGH" | "URGENT" }),
    ...(dueFrom ? { dueFrom } : {}),
    ...(dueTo ? { dueTo } : {}),
  }
  const { data, isLoading, isError, refetch } = trpc.tasks.getAll.useQuery(listInput)
  const tasks = data?.items ?? []
  const total = data?.total ?? 0
  const createTask = trpc.tasks.create.useMutation({
    onSuccess: () => {
      utils.tasks.getAll.invalidate()
      setOpen(false)
      setTitle("")
      setDescription("")
      setDueDate("")
      setAssigneeId(UNASSIGNED)
      toast.success("Задача создана")
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })
  const updateStatus = trpc.tasks.updateStatus.useMutation({
    onSuccess: () => {
      utils.tasks.getAll.invalidate()
      toast.success("Статус обновлен")
    },
  })
  const deleteTask = trpc.tasks.delete.useMutation({
    onSuccess: () => {
      utils.tasks.getAll.invalidate()
      utils.analytics.getTaskWidgets.invalidate()
      toast.success("Задача удалена")
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    createTask.mutate({
      title,
      description: description || undefined,
      dueDate: dueDate || undefined,
      // Поле уходит только когда справочник реально загружен: «Не назначен» при
      // упавшем `users.assignable` — это незнание, а не выбор пользователя.
      ...(directory && !usersFailed && assigneeId !== UNASSIGNED
        ? { assigneeId }
        : {}),
    })
  }

  // Лейблы/тон статуса и приоритета — только из @/lib/labels.ts (taskStatusLabels,
  // priorityLabels, priorityToneClass). Локальных копий мапов здесь нет.

  const assigneeItems = Object.fromEntries([
    [UNASSIGNED, "Не назначен"],
    ...(directory?.items ?? []).map((user) => [user.id, user.name]),
  ])

  const activeFilterCount = [
    statusFilter !== "ALL",
    priorityFilter !== "ALL",
    Boolean(dueFrom),
    Boolean(dueTo),
  ].filter(Boolean).length

  const resetFilters = () => {
    setStatusFilter("ALL")
    setPriorityFilter("ALL")
    setDueFrom("")
    setDueTo("")
    setSkip(0)
  }

  // Выгрузку строит сервер (W4): строки за фильтрами, а не только экран.
  const exportCsv = async () => {
    if (exportInFlight.current) return
    exportInFlight.current = true
    setIsExportingCsv(true)

    try {
      const file = await utils.tasks.exportCsv.fetch({
        ...(statusFilter === "ALL" ? {} : { status: statusFilter as "TODO" | "IN_PROGRESS" | "REVIEW" | "DONE" | "CANCELLED" }),
        ...(priorityFilter === "ALL" ? {} : { priority: priorityFilter as "LOW" | "MEDIUM" | "HIGH" | "URGENT" }),
        ...(dueFrom ? { dueFrom } : {}),
        ...(dueTo ? { dueTo } : {}),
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
    } finally {
      exportInFlight.current = false
      setIsExportingCsv(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Задачи</h1>
          <p className="text-muted-foreground">Управление задачами</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={exportCsv} disabled={isExportingCsv} aria-busy={isExportingCsv}>
            <Download className="mr-2 h-4 w-4" />
            {isExportingCsv ? "Выгрузка CSV…" : "CSV"}
          </Button>
          <FilterSheet activeCount={activeFilterCount} onReset={resetFilters}>
            <div className="grid gap-2">
              <Label htmlFor="tasks-status-filter">Статус</Label>
              <Select
                value={statusFilter}
                onValueChange={(next: string) => {
                  setStatusFilter(next)
                  setSkip(0)
                }}
                items={taskStatusOptions}
              >
                <SelectTrigger id="tasks-status-filter" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(taskStatusOptions).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="tasks-priority-filter">Приоритет</Label>
              <Select
                value={priorityFilter}
                onValueChange={(next: string) => {
                  setPriorityFilter(next)
                  setSkip(0)
                }}
                items={{
                  ALL: "Все приоритеты",
                  LOW: "Низкий",
                  MEDIUM: "Средний",
                  HIGH: "Высокий",
                  URGENT: "Срочный",
                }}
              >
                <SelectTrigger id="tasks-priority-filter" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">Все приоритеты</SelectItem>
                  <SelectItem value="LOW">Низкий</SelectItem>
                  <SelectItem value="MEDIUM">Средний</SelectItem>
                  <SelectItem value="HIGH">Высокий</SelectItem>
                  <SelectItem value="URGENT">Срочный</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="tasks-due-from">Срок с</Label>
                <Input
                  id="tasks-due-from"
                  type="date"
                  value={dueFrom}
                  onChange={(event) => {
                    setDueFrom(event.target.value)
                    setSkip(0)
                  }}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="tasks-due-to">Срок по</Label>
                <Input
                  id="tasks-due-to"
                  type="date"
                  value={dueTo}
                  onChange={(event) => {
                    setDueTo(event.target.value)
                    setSkip(0)
                  }}
                />
              </div>
            </div>
          </FilterSheet>
          <Button nativeButton={false} variant="outline" render={<Link href="/tasks/board" />}>
            <LayoutList className="mr-2 h-4 w-4" />
            Доска
          </Button>
          <Dialog open={open} onOpenChange={setOpen}>
          {canWrite && (
            <DialogTrigger render={<Button />}>
              <Plus className="mr-2 h-4 w-4" />
              Добавить задачу
            </DialogTrigger>
          )}
          <DialogContent>
            <form onSubmit={handleSubmit}>
              <DialogHeader>
                <DialogTitle>Создать задачу</DialogTitle>
                <DialogDescription>Добавьте новую задачу</DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-4">
                <div className="grid gap-2">
                  <Label htmlFor="title">Название *</Label>
                  <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} required />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="description">Описание</Label>
                  <Textarea id="description" value={description} onChange={(e) => setDescription(e.target.value)} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="dueDate">Срок выполнения</Label>
                  <Input id="dueDate" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="task-create-assignee">Исполнитель</Label>
                  <Select
                    value={assigneeId}
                    onValueChange={(next: string) => setAssigneeId(next)}
                    items={assigneeItems}
                    disabled={usersFailed || !directory}
                  >
                    <SelectTrigger id="task-create-assignee" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(assigneeItems).map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {usersFailed ? (
                    <p className="text-xs text-muted-foreground">
                      Сотрудники не загрузились — задачу создайте без исполнителя и назначьте позже.
                    </p>
                  ) : (
                    directory && directory.total > directory.items.length && (
                      <p className="text-xs text-muted-foreground">
                        Показаны {directory.items.length} из {directory.total} активных сотрудников —
                        назначить можно только из списка выше.
                      </p>
                    )
                  )}
                </div>
              </div>
              <DialogFooter>
                <Button type="submit" disabled={createTask.isPending}>
                  {createTask.isPending ? "Создание…" : "Создать"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        </div>
      </div>

      {isLoading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Загрузка задач…</p>
      ) : isError ? (
        <QueryError subject="задачи" onRetry={refetch} />
      ) : (
        <>
          {tasks.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {activeFilterCount > 0
                ? "Нет задач по выбранным фильтрам"
                : "Задач пока нет — создайте первую"}
            </p>
          )}
          <div className="space-y-2">
            {tasks.map((task) => (
            <Card key={task.id} className="min-w-0">
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <RecordCardTitle
                    text={task.title}
                    icon={
                      task.status === "DONE" ? (
                        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <Clock className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
                      )
                    }
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`text-xs font-medium ${priorityToneClass(task.priority)}`}>
                      {priorityLabels[task.priority] ?? task.priority}
                    </span>
                    <StatusBadge kind="task" status={task.status} />
                    {canWrite && <TaskEditor task={task} />}
                    {canDelete && (
                      <ConfirmDelete
                        subject="задачу"
                        name={task.title}
                        ariaLabel={`Удалить задачу ${task.title}`}
                        detail="Задача исчезнет из списков сделки и проекта."
                        onConfirm={() => deleteTask.mutate({ id: task.id })}
                        isPending={deleteTask.isPending}
                      >
                        <Trash2 className="mr-1 h-3 w-3" />
                        Удалить
                      </ConfirmDelete>
                    )}
                    {canWrite && task.status !== "DONE" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => updateStatus.mutate({ id: task.id, status: "DONE" })}
                        disabled={updateStatus.isPending}
                      >
                        Выполнить
                      </Button>
                    )}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="pt-0">
                {task.description && (
                  <p className="text-sm text-muted-foreground mb-2 [overflow-wrap:anywhere]">
                    {task.description}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-4 text-sm text-muted-foreground">
                  {task.dueDate && (
                    <div className="flex items-center gap-1">
                      <Calendar className="h-4 w-4" />
                      {format(dateOnlyAnchor(task.dueDate), "dd MMM yyyy", { locale: ru })}
                    </div>
                  )}
                  {/* flex-элемент без min-w-0 не сжимается ниже min-content, а в
                      min-content «break-word» не участвует — неделимое название
                      сделки на 390px распирало карточку до scrollWidth 497. */}
                  {task.assignee && (
                    <span className="flex min-w-0 items-center gap-1">
                      <UserRound className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        Исполнитель: {task.assignee.name}
                      </span>
                    </span>
                  )}
                  {task.deal && (
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      Сделка: {task.deal.title}
                    </span>
                  )}
                  {task.project && (
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      Проект: {task.project.name}
                    </span>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
          </div>
          <ListPagination label="задач" total={total} take={LIST_PAGE_DEFAULT} skip={skip} onPage={setSkip} />
        </>
      )}
    </div>
  )
}
