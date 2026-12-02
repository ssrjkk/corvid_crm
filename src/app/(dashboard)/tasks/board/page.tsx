"use client"

import { useState } from "react"
import Link from "next/link"
import {
  DndContext,
  DragEndEvent,
  DragOverlay,
  DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core"
import { SortableContext, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { toast } from "sonner"
import { trpc } from "@/lib/trpc/client"
import { QueryError } from "@/components/query-error"
import type { RouterOutputs } from "@/server/routers/_app"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { GripVertical } from "lucide-react"
import { TaskEditor } from "@/components/task-editor"
import { formatDateOnly, priorityLabels, taskStatusLabels } from "@/lib/labels"
import { usePermissions } from "@/lib/use-permissions"
import { PICKER_INPUT } from "@/lib/list-limits"

type Task = RouterOutputs["tasks"]["getAll"]["items"][number]
type TaskStatus = Task["status"]

const columns: { id: TaskStatus; title: string; accent: string }[] = [
  { id: "TODO", title: "К выполнению", accent: "bg-muted-foreground" },
  { id: "IN_PROGRESS", title: "В работе", accent: "bg-primary" },
  { id: "REVIEW", title: "На проверке", accent: "bg-chart-4" },
  { id: "DONE", title: "Выполнено", accent: "bg-emerald-500" },
  { id: "CANCELLED", title: "Отменено", accent: "bg-destructive" },
]

function priorityVariant(priority: string): "default" | "secondary" | "destructive" | "outline" {
  if (priority === "URGENT") return "destructive"
  if (priority === "HIGH") return "default"
  if (priority === "LOW") return "outline"
  return "secondary"
}

function TaskCardBody({ task, editable }: { task: Task; editable: boolean }) {
  return (
    <Card>
      <CardContent className="space-y-2 p-3 pr-10">
        <div className="text-sm font-medium">{task.title}</div>
        {task.description && (
          <p className="line-clamp-2 text-xs text-muted-foreground">{task.description}</p>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={priorityVariant(task.priority)}>
            {priorityLabels[task.priority] ?? task.priority}
          </Badge>
          {task.dueDate && (
            <span className="text-xs text-muted-foreground">до {formatDateOnly(task.dueDate)}</span>
          )}
          {editable && <TaskEditor task={task} />}
        </div>
        {(task.deal || task.project) && (
          <div className="space-y-0.5 border-t pt-2 text-xs text-muted-foreground">
            {task.deal && (
              <Link
                href={`/deals/${task.deal.id}`}
                title={task.deal.title}
                className="block truncate hover:underline max-md:min-h-11 max-md:whitespace-normal"
                onPointerDown={(event) => event.stopPropagation()}
              >
                Сделка: {task.deal.title}
              </Link>
            )}
            {task.project && (
              <Link
                href={`/projects/${task.project.id}`}
                title={task.project.name}
                className="block truncate hover:underline max-md:min-h-11 max-md:whitespace-normal"
                onPointerDown={(event) => event.stopPropagation()}
              >
                Проект: {task.project.name}
              </Link>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function SortableTaskCard({ task, disabled }: { task: Task; disabled: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    disabled,
  })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  }
  return (
    <div ref={setNodeRef} style={style} className="relative">
      <TaskCardBody task={task} editable={!disabled} />
      {!disabled && (
        <button
          type="button"
          aria-label={`Перетащить задачу «${task.title}»`}
          className="absolute right-1 top-1 rounded-md p-1.5 text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

function TaskColumn({
  column,
  tasks,
  disabled,
}: {
  column: (typeof columns)[number]
  tasks: Task[]
  disabled: boolean
}) {
  const { setNodeRef, isOver } = useDroppable({ id: column.id, disabled })
  return (
    <div className="w-72 flex-shrink-0">
      <Card className={isOver ? "ring-2 ring-primary" : undefined}>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm font-medium">
            <span className={`h-2.5 w-2.5 rounded-full ${column.accent}`} />
            {column.title}
            <span className="ml-auto text-muted-foreground">{tasks.length}</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div ref={setNodeRef} className="min-h-[200px] space-y-2">
            <SortableContext items={tasks.map((task) => task.id)}>
              {tasks.map((task) => (
                <SortableTaskCard key={task.id} task={task} disabled={disabled} />
              ))}
            </SortableContext>
            {tasks.length === 0 && (
              <p className="pt-6 text-center text-xs text-muted-foreground">Перетащите задачу сюда</p>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

export default function TasksBoardPage() {
  const { canWrite } = usePermissions()
  const utils = trpc.useUtils()
  // Доска берёт полную страницу задач (W4). Ключ запроса — один объект на
  // всю волну оптимистичного обновления: `setData(undefined, …)` писал бы в
  // кэш другого ключа, и перетаскивание «откатывалось» бы при ре-фетче.
  const { data: taskPage, isLoading, isError, refetch } = trpc.tasks.getAll.useQuery(PICKER_INPUT)
  const tasks = taskPage?.items

  const updateStatus = trpc.tasks.updateStatus.useMutation({
    onMutate: async ({ id, status }) => {
      await utils.tasks.getAll.cancel(PICKER_INPUT)
      const previous = utils.tasks.getAll.getData(PICKER_INPUT)
      utils.tasks.getAll.setData(PICKER_INPUT, (old) =>
        old ? { ...old, items: old.items.map((task) => (task.id === id ? { ...task, status } : task)) } : old
      )
      return { previous }
    },
    onError: (error, _variables, context) => {
      if (context?.previous) {
        utils.tasks.getAll.setData(PICKER_INPUT, context.previous)
      }
      toast.error(error.message)
    },
    onSuccess: () => toast.success("Статус задачи обновлён"),
    onSettled: () => {
      utils.tasks.getAll.invalidate()
      utils.analytics.getTaskWidgets.invalidate()
    },
  })

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )
  const [activeId, setActiveId] = useState<string | null>(null)

  const handleDragStart = (event: DragStartEvent) => {
    setActiveId(String(event.active.id))
  }

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveId(null)
    if (!canWrite) return
    const { active, over } = event
    if (!over || !tasks) return

    const taskId = String(active.id)
    const overId = String(over.id)
    const targetStatus =
      columns.find((column) => column.id === overId)?.id ??
      tasks.find((task) => task.id === overId)?.status
    const task = tasks.find((item) => item.id === taskId)

    if (!targetStatus || !task || task.status === targetStatus) return
    updateStatus.mutate({ id: taskId, status: targetStatus })
  }

  if (isLoading) {
    return <div className="py-10 text-center text-sm text-muted-foreground">Загрузка задач...</div>
  }

  if (isError) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Доска задач</h1>
          <p className="text-muted-foreground">Задачи не получены — это сбой запроса, а не пустая доска.</p>
        </div>
        <QueryError subject="задачи" onRetry={refetch} />
      </div>
    )
  }

  const activeTask = tasks?.find((task) => task.id === activeId)
  const openTasks = tasks?.filter((task) => task.status !== "DONE" && task.status !== "CANCELLED") ?? []

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Доска задач</h1>
          <p className="text-muted-foreground">
            Kanban по статусам · открытых задач: {openTasks.length}
          </p>
        </div>
        <Button nativeButton={false} variant="outline" render={<Link href="/tasks" />}>
          Списком
        </Button>
      </div>

      <p className="text-xs text-muted-foreground min-[1800px]:hidden">
        Прокрутите доску вбок, чтобы увидеть все колонки.
      </p>

      <DndContext sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
        <div
          className="flex gap-4 overflow-x-auto pb-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          tabIndex={0}
          role="region"
          aria-label="Колонки доски задач"
        >
          {columns.map((column) => (
            <TaskColumn
              key={column.id}
              column={column}
              tasks={tasks?.filter((task) => task.status === column.id) ?? []}
              disabled={!canWrite}
            />
          ))}
        </div>
        <DragOverlay>
          {activeTask ? (
            <div className="w-72">
              {/* Оверлей — снимок перетаскиваемой карточки: действия в нём не
                  нажимаются, поэтому редактор и удаление не рендерим. */}
              <TaskCardBody task={activeTask} editable={false} />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <p className="text-xs text-muted-foreground">
        {taskStatusLabels.TODO} → {taskStatusLabels.DONE}: перетаскивание обновляет статус задачи и
        сохраняет его в базе.
      </p>
    </div>
  )
}
