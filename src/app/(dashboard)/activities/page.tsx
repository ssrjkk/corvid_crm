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
import { Plus, Phone, Mail, MessageSquare, Users, FileText, Trash2 } from "lucide-react"
import { ConfirmDelete } from "@/components/confirm-delete"
import { format } from "date-fns"
import { ru } from "date-fns/locale"
import { toast } from "sonner"
import { activityTypeLabels } from "@/lib/labels"
import { LIST_PAGE_DEFAULT } from "@/lib/list-limits"
import { ListPagination } from "@/components/list-pagination"
import { usePermissions } from "@/lib/use-permissions"

export default function ActivitiesPage() {
  const { canWrite, canDelete } = usePermissions()
  const [open, setOpen] = useState(false)
  const [type, setType] = useState("NOTE")
  const [title, setTitle] = useState("")
  const [content, setContent] = useState("")
  const [skip, setSkip] = useState(0)

  const utils = trpc.useUtils()
  // Лента активностей растёт быстрее всего, поэтому страница ограничена явно (W4).
  const { data, isLoading, isError, refetch } = trpc.activities.getAll.useQuery({
    take: LIST_PAGE_DEFAULT,
    skip,
  })
  const activities = data?.items ?? []
  const total = data?.total ?? 0
  const createActivity = trpc.activities.create.useMutation({
    onSuccess: () => {
      utils.activities.getAll.invalidate()
      // Новая запись — в начале ленты, то есть на первой странице.
      setSkip(0)
      setOpen(false)
      setType("NOTE")
      setTitle("")
      setContent("")
      toast.success("Активность добавлена")
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    createActivity.mutate({
      type: type as "NOTE" | "CALL" | "EMAIL" | "MEETING" | "MESSAGE" | "OTHER",
      title: title || undefined,
      content,
    })
  }

  const deleteActivity = trpc.activities.delete.useMutation({
    onSuccess: () => {
      utils.activities.getAll.invalidate()
      toast.success("Активность удалена")
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })

  const getIcon = (activityType: string) => {
    switch (activityType) {
      case "CALL":
        return <Phone className="mt-0.5 h-4 w-4 shrink-0" />
      case "EMAIL":
        return <Mail className="mt-0.5 h-4 w-4 shrink-0" />
      case "MEETING":
        return <Users className="mt-0.5 h-4 w-4 shrink-0" />
      case "MESSAGE":
        return <MessageSquare className="mt-0.5 h-4 w-4 shrink-0" />
      default:
        return <FileText className="mt-0.5 h-4 w-4 shrink-0" />
    }
  }

  // Тип активности — только activityTypeLabels из @/lib/labels.ts. Локальных копий нет.

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Активности</h1>
          <p className="text-muted-foreground">История взаимодействий с клиентами</p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          {canWrite && (
            <DialogTrigger render={<Button />}>
              <Plus className="mr-2 h-4 w-4" />
              Добавить активность
            </DialogTrigger>
          )}
          <DialogContent>
            <form onSubmit={handleSubmit}>
              <DialogHeader>
                <DialogTitle>Добавить активность</DialogTitle>
                <DialogDescription>Запишите взаимодействие с клиентом</DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-4">
                <div className="grid gap-2">
                  <Label htmlFor="type">Тип</Label>
                  <Select value={type} onValueChange={(v: string) => setType(v)} items={activityTypeLabels}>
                    <SelectTrigger id="type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="NOTE">Заметка</SelectItem>
                      <SelectItem value="CALL">Звонок</SelectItem>
                      <SelectItem value="EMAIL">Письмо</SelectItem>
                      <SelectItem value="MEETING">Встреча</SelectItem>
                      <SelectItem value="MESSAGE">Сообщение</SelectItem>
                      <SelectItem value="OTHER">Другое</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="title">Заголовок</Label>
                  <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="content">Содержание *</Label>
                  <Textarea id="content" value={content} onChange={(e) => setContent(e.target.value)} required />
                </div>
              </div>
              <DialogFooter>
                <Button type="submit" disabled={createActivity.isPending}>
                  {createActivity.isPending ? "Создание..." : "Создать"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      {isLoading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Загрузка…</p>
      ) : isError ? (
        <QueryError subject="активности" onRetry={refetch} />
      ) : (
        <div className="space-y-3">
          {activities.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">Активностей пока нет</p>
          )}
          {activities.map((activity) => {
            const heading = activity.title || (activityTypeLabels[activity.type] ?? activity.type)
            return (
            <Card key={activity.id}>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <RecordCardTitle
                    text={heading}
                    icon={getIcon(activity.type)}
                  />
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {format(new Date(activity.createdAt), "dd MMM yyyy HH:mm", { locale: ru })}
                  </span>
                </div>
              </CardHeader>
              <CardContent className="pt-0">
                <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{activity.content}</p>
                <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                  {activity.deal && (
                    <span className="[overflow-wrap:anywhere]">Сделка: {activity.deal.title}</span>
                  )}
                  {activity.contact && (
                    <span className="[overflow-wrap:anywhere]">
                      Контакт: {activity.contact.firstName} {activity.contact.lastName}
                    </span>
                  )}
                </div>
                {canDelete && (
                  <div className="mt-3">
                    <ConfirmDelete
                      subject="активность"
                      name={heading}
                      ariaLabel={`Удалить активность ${heading}`}
                      detail="Запись исчезнет из истории без возможности восстановления."
                      onConfirm={() => deleteActivity.mutate({ id: activity.id })}
                      isPending={deleteActivity.isPending}
                    >
                      <Trash2 className="mr-1 h-3 w-3" />
                      Удалить
                    </ConfirmDelete>
                  </div>
                )}
              </CardContent>
            </Card>
            )
          })}
          <ListPagination label="активностей" total={total} take={LIST_PAGE_DEFAULT} skip={skip} onPage={setSkip} />
        </div>
      )}
    </div>
  )
}
