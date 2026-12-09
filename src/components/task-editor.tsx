"use client"

import { useState } from "react"
import { Pencil } from "lucide-react"
import { toast } from "sonner"
import { trpc } from "@/lib/trpc/client"
import type { RouterOutputs } from "@/server/routers/_app"
import { Button } from "@/components/ui/button"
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
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { isoDateOnly, priorityLabels, taskStatusLabels } from "@/lib/labels"
import { PICKER_INPUT } from "@/lib/list-limits"

type Task = RouterOutputs["tasks"]["getAll"]["items"][number]

/** Select не принимает пустое значение; «снято» отправляется как null. */
const UNLINKED = "NONE"

/**
 * Правка задачи: `tasks.update` существовал на сервере, но не вызывался ниоткуда,
 * поэтому готовую задачу нельзя было переименовать, пересрочить или перевязать
 * на другую сделку — только перетащить по статусу. Компонент общий для /tasks и
 * /tasks/board, чтобы карточка и доска не разъехались в наборах полей.
 */
export function TaskEditor({ task }: { task: Task }) {
  const utils = trpc.useUtils()
  const [open, setOpen] = useState(false)
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState(task.updatedAt)
  const [title, setTitle] = useState(task.title)
  const [description, setDescription] = useState(task.description ?? "")
  const [status, setStatus] = useState<Task["status"]>(task.status)
  const [priority, setPriority] = useState<Task["priority"]>(task.priority)
  const [dueDate, setDueDate] = useState(isoDateOnly(task.dueDate))
  const [dealId, setDealId] = useState(task.dealId ?? UNLINKED)
  const [projectId, setProjectId] = useState(task.projectId ?? UNLINKED)
  const [assigneeId, setAssigneeId] = useState(task.assigneeId ?? UNLINKED)

  // Ошибка списка обрабатывается, а не игнорируется: без этого упавший
  // `deals.getAll` выглядел бы как «сделок нет», а сохранение молча отвязало бы
  // задачу от сделки. При ошибке поле не отправляется вовсе.
  const { data: dealPage, isError: dealsFailed } = trpc.deals.getAll.useQuery(PICKER_INPUT, {
    enabled: open,
  })
  const { data: projectPage, isError: projectsFailed } = trpc.projects.getAll.useQuery(PICKER_INPUT, {
    enabled: open,
  })
  // Справочник исполнителей отдельный и активные в нём: `users.list` показывает
  // почты и роли (ADMIN-данные), а для назначения нужно только имя.
  const { data: directory, isError: usersFailed } = trpc.users.assignable.useQuery(undefined, {
    enabled: open,
    placeholderData: undefined,
  })
  const deals = dealPage?.items ?? []
  const projects = projectPage?.items ?? []
  const assignees = directory?.items ?? []

  const updateTask = trpc.tasks.update.useMutation({
    onSuccess: () => {
      utils.tasks.getAll.invalidate()
      utils.analytics.getTaskWidgets.invalidate()
      setOpen(false)
      toast.success("Задача обновлена")
    },
    onError: (error) => {
      toast.error(error.message)
    },
  })

  // Список обновляется инвалидацией, а карточка не перемонтируется: без сброса
  // при открытии диалог показывал бы значения прошлого открытия.
  const onOpenChange = (next: boolean) => {
    if (next) {
      setExpectedUpdatedAt(task.updatedAt)
      setTitle(task.title)
      setDescription(task.description ?? "")
      setStatus(task.status)
      setPriority(task.priority)
      setDueDate(isoDateOnly(task.dueDate))
      setDealId(task.dealId ?? UNLINKED)
      setProjectId(task.projectId ?? UNLINKED)
      setAssigneeId(task.assigneeId ?? UNLINKED)
    }
    setOpen(next)
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    updateTask.mutate({
      id: task.id,
      expectedUpdatedAt,
      title,
      description: description.trim() === "" ? null : description,
      status,
      priority,
      dueDate: dueDate === "" ? null : dueDate,
      // Поле уходит только когда список привязок реально загружен: иначе
      // «пустой» селект означает не «нет сделки», а «мы не знаем».
      ...(dealPage && !dealsFailed
        ? { dealId: dealId === UNLINKED ? null : dealId }
        : {}),
      ...(projectPage && !projectsFailed
        ? { projectId: projectId === UNLINKED ? null : projectId }
        : {}),
      ...(directory && !usersFailed
        ? { assigneeId: assigneeId === UNLINKED ? null : assigneeId }
        : {}),
    })
  }

  const dealItems = Object.fromEntries([
    [UNLINKED, "Без сделки"],
    ...(task.deal ? [[task.deal.id, task.deal.title]] : []),
    ...deals.map((deal) => [deal.id, deal.title]),
  ])
  const projectItems = Object.fromEntries([
    [UNLINKED, "Без проекта"],
    ...(task.project ? [[task.project.id, task.project.name]] : []),
    ...projects.map((project) => [project.id, project.name]),
  ])
  // Отключённый сотрудник выпадает из справочника, но остаётся в задаче: без
  // этого строка показывала бы «Не назначен» вместо реального исполнителя.
  const assigneeItems = Object.fromEntries([
    [UNLINKED, "Не назначен"],
    ...(task.assignee ? [[task.assignee.id, task.assignee.name]] : []),
    ...assignees.map((user) => [user.id, user.name]),
  ])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Правка задачи ${task.title}`}
            className="text-muted-foreground hover:text-foreground"
          />
        }
      >
        <Pencil className="h-3.5 w-3.5" />
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>Правка задачи</DialogTitle>
            <DialogDescription>Измените детали и привязку задачи</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="task-edit-title">Название *</Label>
              <Input
                id="task-edit-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="task-edit-description">Описание</Label>
              <Textarea
                id="task-edit-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="task-edit-status">Статус</Label>
                <Select
                  value={status}
                  onValueChange={(next: string) => setStatus(next as Task["status"])}
                  items={taskStatusLabels}
                >
                  <SelectTrigger id="task-edit-status" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(taskStatusLabels).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="task-edit-priority">Приоритет</Label>
                <Select
                  value={priority}
                  onValueChange={(next: string) => setPriority(next as Task["priority"])}
                  items={priorityLabels}
                >
                  <SelectTrigger id="task-edit-priority" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(priorityLabels).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="task-edit-due">Срок</Label>
                <Input
                  id="task-edit-due"
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="task-edit-deal">Сделка</Label>
                <Select
                  value={dealId}
                  onValueChange={(next: string) => setDealId(next)}
                  items={dealItems}
                  disabled={dealsFailed || !dealPage}
                >
                  <SelectTrigger id="task-edit-deal" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(dealItems).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {dealsFailed && (
                  <p className="text-xs text-muted-foreground">
                    Сделки не загрузились — привязка к сделке останется как была.
                  </p>
                )}
              </div>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="task-edit-project">Проект</Label>
              <Select
                value={projectId}
                onValueChange={(next: string) => setProjectId(next)}
                items={projectItems}
                disabled={projectsFailed || !projectPage}
              >
                <SelectTrigger id="task-edit-project" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(projectItems).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {projectsFailed && (
                <p className="text-xs text-muted-foreground">
                  Проекты не загрузились — привязка к проекту останется как была.
                </p>
              )}
            </div>
            <div className="grid gap-2">
              <Label htmlFor="task-edit-assignee">Исполнитель</Label>
              <Select
                value={assigneeId}
                onValueChange={(next: string) => setAssigneeId(next)}
                items={assigneeItems}
                disabled={usersFailed || !directory}
              >
                <SelectTrigger id="task-edit-assignee" className="w-full">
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
                  Сотрудники не загрузились — исполнитель останется как был.
                </p>
              ) : (
                directory && directory.total > directory.items.length && (
                  <p className="text-xs text-muted-foreground">
                    Показаны {directory.items.length} из {directory.total} активных
                    сотрудников — назначить можно только из списка выше.
                  </p>
                )
              )}
            </div>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={updateTask.isPending}>
              {updateTask.isPending ? "Сохранение…" : "Сохранить"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
