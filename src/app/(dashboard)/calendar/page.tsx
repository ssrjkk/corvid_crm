"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfMonth,
  startOfWeek,
  subMonths,
} from "date-fns"
import { ru } from "date-fns/locale"
import { CalendarDays, CheckSquare, ChevronLeft, ChevronRight, FolderKanban } from "lucide-react"
import { trpc } from "@/lib/trpc/client"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { QueryError } from "@/components/query-error"
import { dateOnlyAnchor, taskStatusLabels } from "@/lib/labels"
import { PICKER_INPUT } from "@/lib/list-limits"

type CalendarEvent = {
  id: string
  title: string
  date: Date
  kind: "task" | "project"
  href: string
  status: string
}

const weekDays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]

export default function CalendarPage() {
  // The current date is only known on the client, so initialise it after mount.
  // This keeps the page prerenderable under Cache Components.
  const [currentMonth, setCurrentMonth] = useState<Date | null>(null)
  const { data: taskPage, isLoading: tasksLoading, isError: tasksFailed, refetch: refetchTasks } = trpc.tasks.getAll.useQuery(PICKER_INPUT)
  const { data: projectPage, isLoading: projectsLoading, isError: projectsFailed, refetch: refetchProjects } = trpc.projects.getAll.useQuery(PICKER_INPUT)
  const tasks = useMemo(() => taskPage?.items ?? [], [taskPage])
  const projects = useMemo(() => projectPage?.items ?? [], [projectPage])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the calendar can only know "today" on the client; this keeps the page prerenderable
    setCurrentMonth(new Date())
  }, [])

  const events = useMemo(() => {
    const list: CalendarEvent[] = []
    for (const task of tasks) {
      if (!task.dueDate) continue
      list.push({
        id: `task-${task.id}`,
        title: task.title,
        date: dateOnlyAnchor(task.dueDate),
        kind: "task",
        href: task.dealId ? `/deals/${task.dealId}` : "/tasks",
        status: taskStatusLabels[task.status] ?? task.status,
      })
    }
    for (const project of projects) {
      if (!project.deadline) continue
      list.push({
        id: `project-${project.id}`,
        title: project.name,
        date: dateOnlyAnchor(project.deadline),
        kind: "project",
        href: `/projects/${project.id}`,
        status: "Дедлайн проекта",
      })
    }
    return list.sort((a, b) => a.date.getTime() - b.date.getTime())
  }, [tasks, projects])

  const days = useMemo(() => {
    if (!currentMonth) return []
    return eachDayOfInterval({
      start: startOfWeek(startOfMonth(currentMonth), { weekStartsOn: 1 }),
      end: endOfWeek(endOfMonth(currentMonth), { weekStartsOn: 1 }),
    })
  }, [currentMonth])

  const isLoading = tasksLoading || projectsLoading
  const dataFailed = tasksFailed || projectsFailed

  // Ошибка запроса важнее того, что месяц ещё не известен: сетка не построена,
  // а «Загрузка календаря...» на весь экран убеждала пользователя в обратном.
  if (!dataFailed && (!currentMonth || isLoading)) {
    return <div className="py-10 text-center text-sm text-muted-foreground">Загрузка календаря...</div>
  }

  const today = new Date()
  const monthEvents = currentMonth ? events.filter((event) => isSameMonth(event.date, currentMonth)) : []

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Календарь</h1>
          <p className="text-muted-foreground">
            {dataFailed
              ? "Задачи и дедлайны проектов"
              : `Задачи и дедлайны проектов · событий в месяце: ${monthEvents.length}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="icon" aria-label="Предыдущий месяц" onClick={() => setCurrentMonth((month) => (month ? subMonths(month, 1) : month))}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button variant="outline" onClick={() => setCurrentMonth(new Date())}>
            Сегодня
          </Button>
          <Button variant="outline" size="icon" aria-label="Следующий месяц" onClick={() => setCurrentMonth((month) => (month ? addMonths(month, 1) : month))}>
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 capitalize">
            <CalendarDays className="h-5 w-5" />
            {currentMonth ? format(currentMonth, "LLLL yyyy", { locale: ru }) : "—"}
          </CardTitle>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-primary" />
              Задачи
            </span>
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-chart-4" />
              Проекты
            </span>
          </div>
        </CardHeader>
        <CardContent
          className="overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          tabIndex={0}
          role="region"
          aria-label="Календарь"
        >
          <p className="mb-2 text-xs text-muted-foreground lg:hidden">
            Прокрутите вбок, чтобы увидеть всю неделю
          </p>
          <div className="min-w-[640px] space-y-2 pb-1">
          <div className="grid grid-cols-7 gap-2 text-center text-xs font-medium text-muted-foreground">
            {weekDays.map((day) => (
              <div key={day} className="py-1">
                {day}
              </div>
            ))}
          </div>

          {dataFailed ? (
            <div className="space-y-2">
              {tasksFailed && <QueryError subject="задачи" onRetry={refetchTasks} />}
              {projectsFailed && <QueryError subject="проекты" onRetry={refetchProjects} />}
            </div>
          ) : (
            <div className="grid grid-cols-7 gap-2">
              {days.map((day) => {
                const dayEvents = events.filter((event) => isSameDay(event.date, day))
                const isToday = isSameDay(day, today)
                const inMonth = currentMonth ? isSameMonth(day, currentMonth) : false

                return (
                  <div
                    key={day.toISOString()}
                    className={`min-h-28 rounded-lg border p-2 ${
                      inMonth ? "bg-background" : "bg-muted/40 text-muted-foreground"
                    } ${isToday ? "ring-2 ring-primary" : ""}`}
                  >
                    <div className="mb-1 flex items-center justify-between">
                      <span className={`text-xs font-medium ${isToday ? "text-primary" : ""}`}>
                        {format(day, "d")}
                      </span>
                      {dayEvents.length > 0 && (
                        <Badge variant="secondary" className="px-1 text-[10px]">
                          {dayEvents.length}
                        </Badge>
                      )}
                    </div>
                    <div className="space-y-1">
                      {dayEvents.slice(0, 3).map((event) => (
                        <Link
                          key={event.id}
                          href={event.href}
                          className={`flex items-start gap-1 rounded px-1 py-0.5 text-[11px] leading-tight hover:bg-accent ${
                            // --chart-4 как ТЕКСТ запрещён (см. SOFT_WAIT_BADGE в
                            // lib/labels.ts): на бумажной ячейке замера 11px дал
                            // 2.11:1 при норме 4.5 — axe подсветил это как
                            // color-contrast×2 serious. Янтарь из той же пары, что
                            // priorityToneClass(HIGH): на этой ячейке 4.70 в светлой
                            // и 13.43 в тёмной теме, axe чист (замер — после фикса).
                            event.kind === "task" ? "text-primary" : "text-amber-700 dark:text-amber-300"
                          }`}
                          title={`${event.title} · ${event.status}`}
                        >
                          {event.kind === "task" ? (
                            <CheckSquare className="mt-0.5 h-2.5 w-2.5 shrink-0" />
                          ) : (
                            <FolderKanban className="mt-0.5 h-2.5 w-2.5 shrink-0" />
                          )}
                          <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">{event.title}</span>
                        </Link>
                      ))}
                      {dayEvents.length > 3 && (
                        <div className="px-1 text-[10px] text-muted-foreground">
                          +{dayEvents.length - 3} ещё
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
