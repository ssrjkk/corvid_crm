"use client"

import { useRef, useState } from "react"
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
import type {
  Announcements,
  ScreenReaderInstructions,
  UniqueIdentifier,
} from "@dnd-kit/core"
import { CSS } from "@dnd-kit/utilities"
import { toast } from "sonner"
import { trpc } from "@/lib/trpc/client"
import { QueryError } from "@/components/query-error"
import type { RouterOutputs } from "@/server/routers/_app"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { GripVertical, UserRound } from "lucide-react"
import { TaskEditor } from "@/components/task-editor"
import { formatDateOnly, priorityLabels, taskStatusLabels } from "@/lib/labels"
import { usePermissions } from "@/lib/use-permissions"
import { LIST_PAGE_DEFAULT } from "@/lib/list-limits"
import { ListPagination } from "@/components/list-pagination"

type TaskPage = RouterOutputs["tasks"]["getAll"]
type Task = TaskPage["items"][number]
type TaskStatus = Task["status"]

function useTaskPage(status: TaskStatus) {
  const [skip, setSkip] = useState(0)
  const query = trpc.tasks.getAll.useQuery({ status, take: LIST_PAGE_DEFAULT, skip })
  return { ...query, onPage: setSkip }
}

// Заголовки колонок — из `taskStatusLabels`, а не переписаны рядом: доска звала
// отменённую задачу «Отменено», хотя бейдж той же задачи на этом же экране —
// «Отменена» (src/lib/labels.ts:15). Одна сущность не может иметь две метки.
const columns: { id: TaskStatus; title: string; accent: string }[] = (
  [
    ["TODO", "bg-muted-foreground"],
    ["IN_PROGRESS", "bg-primary"],
    ["REVIEW", "bg-chart-4"],
    ["DONE", "bg-emerald-500"],
    ["CANCELLED", "bg-destructive"],
  ] as const
).map(([id, accent]) => ({ id, accent, title: taskStatusLabels[id] }))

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
          {task.assignee && (
            <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <UserRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate" title={task.assignee.name}>{task.assignee.name}</span>
            </span>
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
  page,
  onPage,
  disabled,
}: {
  column: (typeof columns)[number]
  page: TaskPage
  onPage: (skip: number) => void
  disabled: boolean
}) {
  const { items: tasks, total, limit, offset } = page
  const { setNodeRef, isOver } = useDroppable({ id: column.id, disabled })
  return (
    <div className="w-72 flex-shrink-0">
      <Card className={isOver ? "ring-2 ring-primary" : undefined}>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm font-medium">
            <span className={`h-2.5 w-2.5 rounded-full ${column.accent}`} />
            {column.title}
            <span className="ml-auto text-muted-foreground">{total}</span>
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
          <ListPagination
            label={`задач «${column.title}»`}
            total={total}
            take={limit}
            skip={offset}
            onPage={onPage}
          />
        </CardContent>
      </Card>
    </div>
  )
}

export default function TasksBoardPage() {
  const { canWrite } = usePermissions()
  const utils = trpc.useUtils()
  // У каждой колонки свой ключ и страница; загруженные карточки нужны только
  // для dnd, а счётчики берутся из total, не из ограниченного окна items.
  const taskPages = {
    TODO: useTaskPage("TODO"),
    IN_PROGRESS: useTaskPage("IN_PROGRESS"),
    REVIEW: useTaskPage("REVIEW"),
    DONE: useTaskPage("DONE"),
    CANCELLED: useTaskPage("CANCELLED"),
  }
  const pages = Object.values(taskPages)
  const tasks = pages.flatMap((page) => page.data?.items ?? [])
  const dragPending = useRef(false)

  const updateStatus = trpc.tasks.updateStatus.useMutation({
    onError: (error) => toast.error(error.message),
    onSuccess: () => toast.success("Статус задачи обновлён"),
    // Не переносим карточку в чужой ключ кэша: сервер пересчитает обе колонки
    // и их границы. isPending остаётся true до завершения инвалидации.
    onSettled: async () => {
      try {
        await Promise.all([
          utils.tasks.getAll.invalidate(),
          utils.analytics.getTaskWidgets.invalidate(),
          utils.analytics.getSummary.invalidate(),
          utils.deals.getById.invalidate(),
          utils.projects.getById.invalidate(),
        ])
      } finally {
        dragPending.current = false
      }
    },
  })

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )
  const [activeId, setActiveId] = useState<string | null>(null)

  // Доска говорит по-русски. Дефолтные анонсы dnd-kit английские («To pick up a
  // draggable item, press the space bar…»): с клавиатуры перетаскивание возможно,
  // но подсказки о нём читались на чужом языке. Живёт в live-регионе, поэтому
  // доступное имя элемента его не заменяет.
  const taskTitle = (id: UniqueIdentifier) =>
    tasks?.find((task) => task.id === String(id))?.title ?? null

  // Цель ищется в обоих списках: `over.id` — то статус колонки, то id чужой
  // карточки, по которому dnd-kit определяет позицию в колонке.
  const targetName = (id: UniqueIdentifier | null | undefined) => {
    if (id === null || id === undefined) return null
    const column = columns.find((item) => item.id === id)
    if (column) return `колонка «${column.title}»`
    const title = taskTitle(id)
    return title ? `задача «${title}»` : null
  }

  const screenReaderInstructions: ScreenReaderInstructions = {
    draggable:
      "Нажмите пробел, чтобы взять задачу. Стрелками выберите колонку, пробелом отпустите, Escape отменит перетаскивание.",
  }

  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const title = taskTitle(active.id)
      return title ? `Взята задача «${title}»` : "Взята задача"
    },
    onDragOver: ({ active, over }) => {
      const to = targetName(over?.id)
      return to ? `Задача «${taskTitle(active.id) ?? ""}» над ${to}` : undefined
    },
    onDragEnd: ({ active, over }) => {
      const title = taskTitle(active.id) ?? "Задача"
      const to = targetName(over?.id)
      return to ? `Задача «${title}» отпущена: ${to}` : `Задача «${title}» вернулась на место`
    },
    onDragCancel: ({ active }) =>
      `Перетаскивание отменено, задача «${taskTitle(active.id) ?? ""}» вернулась на место`,
  }

  const handleDragStart = (event: DragStartEvent) => {
    if (!canWrite || updateStatus.isPending || dragPending.current) return
    setActiveId(String(event.active.id))
  }

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveId(null)
    if (!canWrite || updateStatus.isPending || dragPending.current) return
    const { active, over } = event
    if (!over) return

    const taskId = String(active.id)
    const overId = String(over.id)
    const targetStatus =
      columns.find((column) => column.id === overId)?.id ??
      tasks.find((task) => task.id === overId)?.status
    const task = tasks.find((item) => item.id === taskId)

    if (!targetStatus || !task || task.status === targetStatus) return
    // Защита и до ближайшего React-render: два drop-события не отправят две мутации.
    dragPending.current = true
    updateStatus.mutate({ id: taskId, status: targetStatus })
  }

  if (pages.some((page) => page.isError)) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Доска задач</h1>
          <p className="text-muted-foreground">Задачи не получены — это сбой запроса, а не пустая доска.</p>
        </div>
        <QueryError subject="задачи" onRetry={() => Promise.all(pages.map((page) => page.refetch()))} />
      </div>
    )
  }

  if (pages.some((page) => page.isLoading || !page.data)) {
    return <div className="py-10 text-center text-sm text-muted-foreground">Загрузка задач…</div>
  }

  const activeTask = tasks.find((task) => task.id === activeId)
  const openTotal = taskPages.TODO.data!.total + taskPages.IN_PROGRESS.data!.total + taskPages.REVIEW.data!.total

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Доска задач</h1>
          <p className="text-muted-foreground">
            Kanban по статусам · открытых задач: {openTotal}
          </p>
        </div>
        <Button nativeButton={false} variant="outline" render={<Link href="/tasks" />}>
          Списком
        </Button>
      </div>

      <p className="text-xs text-muted-foreground min-[1800px]:hidden">
        Прокрутите доску вбок, чтобы увидеть все колонки.
      </p>
      {updateStatus.isPending && (
        <p role="status" className="text-xs text-muted-foreground">Сохранение статуса…</p>
      )}

      <DndContext
        sensors={sensors}
        accessibility={{ screenReaderInstructions, announcements }}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setActiveId(null)}
      >
        <div
          className="flex gap-4 overflow-x-auto pb-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          tabIndex={0}
          role="region"
          aria-label="Колонки доски задач"
        >
          {columns.map((column) => {
            const page = taskPages[column.id]
            return page.data ? (
              <TaskColumn
                key={column.id}
                column={column}
                page={page.data}
                onPage={page.onPage}
                disabled={!canWrite || updateStatus.isPending}
              />
            ) : null
          })}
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
