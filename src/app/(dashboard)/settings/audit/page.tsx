"use client"

import { useState } from "react"
import Link from "next/link"
import { ArrowLeft, ScrollText } from "lucide-react"
import { trpc } from "@/lib/trpc/client"
import { QueryError } from "@/components/query-error"
import { ListPagination } from "@/components/list-pagination"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { auditActionLabels, auditEntityLabels, formatDate } from "@/lib/labels"
import { LIST_PAGE_DEFAULT } from "@/lib/list-limits"

/**
 * Журнал действий (P1). Только чтение: у записей нет кнопок правки или
 * удаления — append-only держится и на уровне API (`audit.list` — единственная
 * процедура роутера). Доступ проверяет сервер, а ссылка в Настройках видна
 * только администратору.
 */
export default function AuditPage() {
  const [skip, setSkip] = useState(0)
  const list = trpc.audit.list.useQuery(
    { take: LIST_PAGE_DEFAULT, skip },
    // 403 — это ответ, а не сбой сети: повторять его три раза незачем,
    // иначе экран VIEWER держит «Загрузка…» вместо честного отказа.
    { retry: false },
  )
  const forbidden = list.error?.data?.code === "FORBIDDEN"
  const data = list.data

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Button variant="ghost" size="sm" nativeButton={false} render={<Link href="/settings" />}>
          <ArrowLeft className="mr-1 h-4 w-4" aria-hidden />
          Настройки
        </Button>
        <h1 className="text-3xl font-bold tracking-tight">Журнал действий</h1>
        <p className="text-muted-foreground">
          Кто и когда удалял записи, менял роли и пароли. Записи только добавляются —
          изменить или удалить их через интерфейс нельзя.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ScrollText className="h-5 w-5" aria-hidden />
            Последние события
          </CardTitle>
        </CardHeader>
        <CardContent>
          {forbidden ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Журнал действий доступен только администратору.
            </p>
          ) : list.isLoading ? (
            <p className="py-10 text-center text-sm text-muted-foreground">Загрузка…</p>
          ) : list.isError ? (
            <QueryError subject="журнал действий" onRetry={list.refetch} />
          ) : !data || data.items.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Записей пока нет — журнал заполнится при удалении или смене доступа.
            </p>
          ) : (
            <div className="space-y-3">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Когда</TableHead>
                      <TableHead>Кто</TableHead>
                      <TableHead>Действие</TableHead>
                      <TableHead>Объект</TableHead>
                      <TableHead>IP</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((entry) => (
                      <TableRow key={entry.id}>
                        <TableCell className="text-muted-foreground">
                          {formatDate(entry.createdAt)}
                        </TableCell>
                        <TableCell>
                          {entry.actor ? (
                            <span className="block">
                              <span className="block font-medium">{entry.actor.name}</span>
                              <span className="block text-xs text-muted-foreground">
                                {entry.actor.email}
                              </span>
                            </span>
                          ) : (
                            <span className="text-muted-foreground">Аккаунт удалён</span>
                          )}
                        </TableCell>
                        <TableCell>
                          {auditActionLabels[entry.action] ?? entry.action}
                        </TableCell>
                        <TableCell>
                          <span className="block">
                            {auditEntityLabels[entry.entityType] ?? entry.entityType}
                          </span>
                          <span className="block max-w-[16rem] truncate text-xs text-muted-foreground">
                            {describeTarget(entry.before, entry.after) ?? entry.entityId}
                          </span>
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {entry.ip ?? "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <ListPagination
                label="записей журнала"
                total={data.total}
                take={LIST_PAGE_DEFAULT}
                skip={skip}
                onPage={setSkip}
              />
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

/**
 * Человеческое имя объекта из снимка. Показываем только безопасные
 * идентифицирующие поля и только если они есть: журнал не должен превращать
 * снимок в свалку JSON, а неизвестная форма — честно откатываться к id.
 */
function describeTarget(
  before: unknown,
  after: unknown,
): string | null {
  const snapshot = (before ?? after) as Record<string, unknown> | null
  if (!snapshot || typeof snapshot !== "object") return null
  for (const key of ["title", "name", "label", "number", "email"]) {
    const value = snapshot[key]
    if (typeof value === "string" && value.trim()) return value
  }
  if (typeof snapshot.firstName === "string") {
    const last = typeof snapshot.lastName === "string" ? ` ${snapshot.lastName}` : ""
    const full = `${snapshot.firstName}${last}`.trim()
    if (full) return full
  }
  if (typeof snapshot.role === "string") return snapshot.role
  return null
}
