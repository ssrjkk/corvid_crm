"use client"

import { useMemo, useState } from "react"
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
import { Plus, Calendar, CheckCircle2, Clock, LayoutList, Download, Trash2 } from "lucide-react"
import { format } from "date-fns"
import { ru } from "date-fns/locale"
import { toast } from "sonner"
import { usePermissions } from "@/lib/use-permissions"
import { downloadCsv } from "@/lib/csv"
import { priorityLabels, priorityToneClass, taskStatusLabels, dateOnlyAnchor, isoDateOnly, isoLocalDay } from "@/lib/labels"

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
  
  const utils = trpc.useUtils()
  const { data: tasks, isLoading, isError, refetch } = trpc.tasks.getAll.useQuery()
  const createTask = trpc.tasks.create.useMutation({
    onSuccess: () => {
      utils.tasks.getAll.invalidate()
      setOpen(false)
      setTitle("")
      setDescription("")
      setDueDate("")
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
    })
  }

  // Лейблы/тон статуса и приоритета — только из @/lib/labels.ts (taskStatusLabels,
  // priorityLabels, priorityToneClass). Локальных копий мапов здесь нет.

  const filteredTasks = useMemo(() => {
    return tasks?.filter((task) => {
      if (statusFilter !== "ALL" && task.status !== statusFilter) return false
      if (priorityFilter !== "ALL" && task.priority !== priorityFilter) return false
      if (dueFrom || dueTo) {
        // «гггг-мм-дд» сравниваются лексикочески = хронологически; сравнение
        // мгновенных значений с локальной полуночью съедает сутки в зонах
        // западнее UTC и тащит в выборку день «по».
        const due = isoDateOnly(task.dueDate)
        if (!due) return false
        if (dueFrom && due < dueFrom) return false
        if (dueTo && due > dueTo) return false
      }
      return true
    })
  }, [tasks, statusFilter, priorityFilter, dueFrom, dueTo])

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
  }

  const exportCsv = () => {
    const rows = filteredTasks ?? []
    downloadCsv("tasks.csv", [
      ["Название", "Описание", "Статус", "Приоритет", "Срок", "Сделка", "Проект", "Создана"],
      ...rows.map((task) => [
        task.title,
        task.description ?? "",
        taskStatusLabels[task.status] ?? task.status,
        priorityLabels[task.priority] ?? task.priority,
        isoDateOnly(task.dueDate),
        task.deal?.title ?? "",
        task.project?.name ?? "",
        isoLocalDay(task.createdAt),
      ]),
    ])
    toast.success("CSV экспортирован")
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Задачи</h1>
          <p className="text-muted-foreground">Управление задачами</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={exportCsv}>
            <Download className="mr-2 h-4 w-4" />
            CSV
          </Button>
          <FilterSheet activeCount={activeFilterCount} onReset={resetFilters}>
            <div className="grid gap-2">
              <Label htmlFor="tasks-status-filter">Статус</Label>
              <Select
                value={statusFilter}
                onValueChange={(next: string) => setStatusFilter(next)}
                items={{
                  ALL: "Все статусы",
                  TODO: "К выполнению",
                  IN_PROGRESS: "В работе",
                  REVIEW: "На проверке",
                  DONE: "Выполнено",
                  CANCELLED: "Отменено",
                }}
              >
                <SelectTrigger id="tasks-status-filter" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">Все статусы</SelectItem>
                  <SelectItem value="TODO">К выполнению</SelectItem>
                  <SelectItem value="IN_PROGRESS">В работе</SelectItem>
                  <SelectItem value="REVIEW">На проверке</SelectItem>
                  <SelectItem value="DONE">Выполнено</SelectItem>
                  <SelectItem value="CANCELLED">Отменено</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="tasks-priority-filter">Приоритет</Label>
              <Select
                value={priorityFilter}
                onValueChange={(next: string) => setPriorityFilter(next)}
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
                  onChange={(event) => setDueFrom(event.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="tasks-due-to">Срок по</Label>
                <Input
                  id="tasks-due-to"
                  type="date"
                  value={dueTo}
                  onChange={(event) => setDueTo(event.target.value)}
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
              </div>
              <DialogFooter>
                <Button type="submit" disabled={createTask.isPending}>
                  {createTask.isPending ? "Создание..." : "Создать"}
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
          {filteredTasks?.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {activeFilterCount > 0
                ? "Нет задач по выбранным фильтрам"
                : "Задач пока нет — создайте первую"}
            </p>
          )}
          <div className="space-y-2">
            {filteredTasks?.map((task) => (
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
        </>
      )}
    </div>
  )
}
