"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Ban, ChevronDown, ChevronUp, Eye, EyeOff, Pencil, Plus, Save, ScrollText, Trash2, UserCheck, X } from "lucide-react"
import { toast } from "sonner"
import { trpc } from "@/lib/trpc/client"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { QueryError } from "@/components/query-error"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { customEntityTypeLabels, customFieldTypeLabels, fieldOptions } from "@/lib/custom-fields"
import { businessPresets } from "@/lib/business-presets"
import { stageKindLabels, userRoleLabels } from "@/lib/labels"
import type { CustomEntityType, CustomFieldType, StageKind, UserRole } from "@/generated/prisma/client"
import { usePermissions } from "@/lib/use-permissions"
import { ConfirmDelete } from "@/components/confirm-delete"
import { ResetPasswordDialog } from "@/components/reset-password-dialog"
import { PICKER_INPUT } from "@/lib/list-limits"
import { passwordStrength } from "@/lib/password-strength"

export default function SettingsPage() {
  // Правка этапов воронки — adminProcedure на сервере, гейт в UI должен совпадать.
  const { canDelete } = usePermissions()
  const utils = trpc.useUtils()
  const { data: stages = [], isLoading, isError: stagesFailed, refetch: refetchStages } = trpc.pipeline.getStages.useQuery()

  // <input type="color"> требует hex — это исключение из правила токенов, не UI-хардкод.
  const [newName, setNewName] = useState("")
  const [newColor, setNewColor] = useState("#7c5cff")
  const [newKind, setNewKind] = useState<StageKind>("OPEN")
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState("")
  const [editColor, setEditColor] = useState("#94a3b8")
  const [editKind, setEditKind] = useState<StageKind>("OPEN")

  const invalidate = () => {
    utils.pipeline.getStages.invalidate()
    utils.deals.getAll.invalidate()
  }

  const createStage = trpc.pipeline.createStage.useMutation({
    onSuccess: () => {
      invalidate()
      setNewName("")
      toast.success("Этап добавлен")
    },
    onError: (error) => toast.error(error.message),
  })
  const updateStage = trpc.pipeline.updateStage.useMutation({
    onSuccess: () => {
      invalidate()
      setEditingId(null)
      toast.success("Этап обновлён")
    },
    onError: (error) => toast.error(error.message),
  })
  const reorder = trpc.pipeline.reorderStages.useMutation({
    onSuccess: () => invalidate(),
    onError: (error) => toast.error(error.message),
  })
  const removeStage = trpc.pipeline.deleteStage.useMutation({
    onSuccess: () => {
      invalidate()
      toast.success("Этап удалён")
    },
    onError: (error) => toast.error(error.message),
  })

  const move = (index: number, direction: -1 | 1) => {
    const next = index + direction
    if (next < 0 || next >= stages.length) return
    const ids = stages.map((s) => s.id)
    ;[ids[index], ids[next]] = [ids[next], ids[index]]
    reorder.mutate({ ids })
  }

  const startEdit = (stage: {
    id: string
    name: string
    color?: string | null
    kind: StageKind
  }) => {
    setEditingId(stage.id)
    setEditName(stage.name)
    setEditColor(stage.color ?? "#94a3b8")
    setEditKind(stage.kind)
  }

  // ===== Кастомные поля (V32/V33 «Универсальность») =====
  const [fieldEntityType, setFieldEntityType] = useState<CustomEntityType>("DEAL")
  const { data: fieldPage, isLoading: fieldsLoading, isError: fieldsFailed, refetch: refetchFields } = trpc.customFields.getAll.useQuery({
    entityType: fieldEntityType,
    ...PICKER_INPUT,
  })
  const fields = fieldPage?.items ?? []

  const [newFieldName, setNewFieldName] = useState("")
  const [newFieldType, setNewFieldType] = useState<CustomFieldType>("TEXT")
  const [newFieldOptions, setNewFieldOptions] = useState("")
  const [editingFieldId, setEditingFieldId] = useState<string | null>(null)
  const [editFieldLabel, setEditFieldLabel] = useState("")
  const [editFieldOptions, setEditFieldOptions] = useState("")

  const switchFieldEntityType = (entityType: CustomEntityType) => {
    setFieldEntityType(entityType)
    setEditingFieldId(null)
  }

  const invalidateFields = () => {
    utils.customFields.getAll.invalidate()
    utils.deals.getById.invalidate()
    utils.companies.getById.invalidate()
    utils.contacts.getById.invalidate()
  }

  const parseOptions = (raw: string) =>
    raw
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)

  const createField = trpc.customFields.create.useMutation({
    onSuccess: () => {
      invalidateFields()
      setNewFieldName("")
      setNewFieldOptions("")
      toast.success("Поле добавлено")
    },
    onError: (error) => toast.error(error.message),
  })
  const updateField = trpc.customFields.update.useMutation({
    onSuccess: () => {
      invalidateFields()
      setEditingFieldId(null)
      toast.success("Поле обновлено")
    },
    onError: (error) => toast.error(error.message),
  })
  // Относительный сдвиг, а не `reorder` со всем списком: страница знает только
  // первую страницу полей, и «полный порядок» с неё был бы неполным.
  const shiftField = trpc.customFields.move.useMutation({
    onSuccess: () => invalidateFields(),
    onError: (error) => toast.error(error.message),
  })
  const removeField = trpc.customFields.delete.useMutation({
    onSuccess: () => {
      invalidateFields()
      toast.success("Поле удалено (значения удалены вместе с ним)")
    },
    onError: (error) => toast.error(error.message),
  })

  // ===== Шаблоны бизнеса (V36) =====
  // Пресет — чистые определения из @/lib/business-presets; сервер применяет
  // их аддитивно и идемпотентно. UI-гейт тот же, что у adminProcedure.
  const [presetId, setPresetId] = useState<string | null>(null)
  const selectedPreset = businessPresets.find((preset) => preset.id === presetId)
  const router = useRouter()
  // После применения шаблона — сразу к делу: воронка уже с этапами.
  const openPipelineAction = { label: "Открыть воронку", onClick: () => router.push("/pipeline") }

  const applyPreset = trpc.presets.applyPreset.useMutation({
    onSuccess: (result) => {
      utils.pipeline.getStages.invalidate()
      utils.deals.getAll.invalidate()
      utils.customFields.getAll.invalidate()
      utils.deals.getById.invalidate()
      utils.companies.getById.invalidate()
      utils.contacts.getById.invalidate()

      const added = result.stagesCreated + result.fieldsCreated
      const skipped = result.stagesSkipped + result.fieldsSkipped
      if (added === 0) {
        toast.success("Шаблон уже применён — новых этапов и полей нет", {
          action: openPipelineAction,
        })
        return
      }
      const message = `Добавлено: этапов ${result.stagesCreated}, полей ${result.fieldsCreated}`
      if (skipped > 0) {
        toast.success(message, {
          description: `${skipped} уже было — не тронуто`,
          action: openPipelineAction,
        })
      } else {
        toast.success(message, { action: openPipelineAction })
      }
    },
    onError: (error) => toast.error(error.message),
  })

  // ===== Доступ: аккаунты и роли (V39) =====
  // Публичной регистрации нет — сотрудников добавляет администратор.
  const { data: me } = trpc.users.me.useQuery()
  const { data: users = [], isLoading: usersLoading } = trpc.users.list.useQuery(undefined, {
    enabled: canDelete,
  })
  const [newUserName, setNewUserName] = useState("")
  const [newUserEmail, setNewUserEmail] = useState("")
  const [newUserPassword, setNewUserPassword] = useState("")
  const [newUserRole, setNewUserRole] = useState<UserRole>("VIEWER")

  const createUser = trpc.users.create.useMutation({
    onSuccess: (user) => {
      utils.users.list.invalidate()
      setNewUserName("")
      setNewUserEmail("")
      setNewUserPassword("")
      setNewUserRole("VIEWER")
      toast.success(`Аккаунт ${user.email} создан`)
    },
    onError: (error) => toast.error(error.message),
  })
  const setUserRole = trpc.users.setRole.useMutation({
    onSuccess: () => {
      utils.users.list.invalidate()
      toast.success("Роль обновлена")
    },
    onError: (error) => toast.error(error.message),
  })
  const setUserActive = trpc.users.setActive.useMutation({
    onSuccess: (user) => {
      utils.users.list.invalidate()
      // Отключение собственного аккаунта сервер запрещает, поэтому сюда
      // приходит только чужая запись — но смена роли себе тоже невозможна,
      // и никакой локальной раскладки стейта здесь не нужно.
      toast.success(
        user.disabledAt
          ? `${user.email} отключён${user.sessionsRevoked ? `, сессий отозвано: ${user.sessionsRevoked}` : ""}`
          : `${user.email} снова активен`,
      )
    },
    onError: (error) => toast.error(error.message),
  })

  // ===== Безопасность собственного аккаунта (P0) =====
  // Доступно любой роли: смена пароля — личное действие, а не запись в CRM.
  const [currentPassword, setCurrentPassword] = useState("")
  const [newPassword, setNewPassword] = useState("")
  const [repeatPassword, setRepeatPassword] = useState("")
  const [showPasswords, setShowPasswords] = useState(false)
  const strength = passwordStrength(newPassword)

  const changePassword = trpc.users.changePassword.useMutation({
    onSuccess: (result) => {
      setCurrentPassword("")
      setNewPassword("")
      setRepeatPassword("")
      setShowPasswords(false)
      toast.success(
        result.sessionsRevoked
          ? `Пароль изменён, другие сессии завершены: ${result.sessionsRevoked}`
          : "Пароль изменён",
      )
    },
    onError: (error) => toast.error(error.message),
  })
  const revokeSessions = trpc.users.revokeSessions.useMutation({
    onSuccess: (result) =>
      toast.success(
        result.sessionsRevoked
          ? `Завершено сессий на других устройствах: ${result.sessionsRevoked}`
          : "Других активных сессий не было",
      ),
    onError: (error) => toast.error(error.message),
  })

  const moveField = (index: number, direction: -1 | 1) => {
    const field = fields[index]
    if (!field) return
    shiftField.mutate({ entityType: fieldEntityType, id: field.id, direction })
  }

  const startFieldEdit = (field: { id: string; label: string; type: string; options: unknown }) => {
    setEditingFieldId(field.id)
    setEditFieldLabel(field.label)
    setEditFieldOptions(
      field.type === "SELECT" ? fieldOptions(field.options).join("\n") : ""
    )
  }

  const submitCreateField = (event: React.FormEvent) => {
    event.preventDefault()
    if (!newFieldName.trim()) return
    createField.mutate({
      entityType: fieldEntityType,
      label: newFieldName.trim(),
      type: newFieldType,
      options: newFieldType === "SELECT" ? parseOptions(newFieldOptions) : undefined,
      order: fields.length,
    })
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Настройки</h1>
        <p className="text-muted-foreground">
          Этапы воронки, поля, доступ сотрудников и безопасность аккаунта
        </p>
        {canDelete && (
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            nativeButton={false}
            render={<Link href="/settings/audit" />}
          >
            <ScrollText className="mr-1 h-4 w-4" aria-hidden />
            Журнал действий
          </Button>
        )}
      </div>

      {canDelete && (
        <Card>
          <CardHeader>
            <CardTitle>Шаблон бизнеса</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Готовый набор этапов и полей под отрасль. Применяется поверх текущих
              настроек: одноимённые этапы и поля пропускаются, ничего не удаляется и не
              переименовывается.
            </p>
            <div className="grid gap-4 lg:grid-cols-[minmax(0,20rem)_1fr]">
              <div className="grid content-start gap-2">
                <Label htmlFor="business-preset">Отрасль</Label>
                <Select
                  value={presetId}
                  onValueChange={(next: string | null) => setPresetId(next)}
                  items={Object.fromEntries(
                    businessPresets.map((preset) => [preset.id, preset.name])
                  )}
                >
                  <SelectTrigger id="business-preset" className="w-full">
                    <SelectValue placeholder="Выберите шаблон" />
                  </SelectTrigger>
                  <SelectContent>
                    {businessPresets.map((preset) => (
                      <SelectItem key={preset.id} value={preset.id}>
                        {preset.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="rounded-lg border bg-muted/30 p-3 text-sm">
                {selectedPreset ? (
                  <div className="space-y-3">
                    <p>{selectedPreset.tagline}</p>
                    <div>
                      <p className="text-xs tracking-wider text-muted-foreground uppercase">
                        Этапы
                      </p>
                      <p>{selectedPreset.stages.map((stage) => stage.name).join(" → ")}</p>
                    </div>
                    {selectedPreset.fields.length > 0 && (
                      <div>
                        <p className="text-xs tracking-wider text-muted-foreground uppercase">
                          Поля
                        </p>
                        <p>
                          {selectedPreset.fields
                            .map(
                              (field) =>
                                `${customEntityTypeLabels[field.entityType]}: ${field.label} (${customFieldTypeLabels[field.type]})`
                            )
                            .join(" · ")}
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-muted-foreground">
                    Выберите отрасль — покажу этапы и поля, которые добавятся.
                    Существующие останутся как есть.
                  </p>
                )}
              </div>
            </div>
            <Button
              type="button"
              disabled={!presetId || applyPreset.isPending}
              onClick={() => presetId && applyPreset.mutate({ presetId })}
            >
              {applyPreset.isPending ? "Применяю…" : "Применить шаблон"}
            </Button>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Безопасность</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            После смены пароля все остальные сессии завершаются: украденная вкладка не
            доживёт до конца семидневного входа. Текущая сессия остаётся активной.
          </p>
          <form
            className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-end"
            onSubmit={(event) => {
              event.preventDefault()
              if (newPassword !== repeatPassword) {
                toast.error("Новый пароль и подтверждение не совпадают")
                return
              }
              changePassword.mutate({ currentPassword, newPassword })
            }}
          >
            <div className="grid gap-2">
              <Label htmlFor="password-current">Текущий пароль</Label>
              <Input
                id="password-current"
                type={showPasswords ? "text" : "password"}
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                autoComplete="current-password"
                required
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="password-new">Новый пароль</Label>
              <Input
                id="password-new"
                type={showPasswords ? "text" : "password"}
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                autoComplete="new-password"
                minLength={8}
                maxLength={128}
                required
                aria-describedby="password-policy"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="password-repeat">Повторите новый</Label>
              <Input
                id="password-repeat"
                type={showPasswords ? "text" : "password"}
                value={repeatPassword}
                onChange={(event) => setRepeatPassword(event.target.value)}
                autoComplete="new-password"
                minLength={8}
                maxLength={128}
                required
              />
            </div>
            <Button type="submit" disabled={changePassword.isPending}>
              {changePassword.isPending ? "Меняю…" : "Сменить пароль"}
            </Button>
          </form>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p id="password-policy" className="text-sm text-muted-foreground">
                Не короче 8 символов; не должен содержать email или имя аккаунта.
                {newPassword && (
                  <>
                    {" "}
                    Надёжность:{" "}
                    <span
                      aria-live="polite"
                      className={
                        strength.label === "Слабый"
                          ? "font-medium text-destructive"
                          : strength.label === "Средний"
                            ? "font-medium text-amber-700 dark:text-amber-300"
                            : "font-medium text-emerald-700 dark:text-emerald-400"
                      }
                    >
                      {strength.label}
                    </span>
                  </>
                )}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-pressed={showPasswords}
                onClick={() => setShowPasswords((value) => !value)}
              >
                {showPasswords ? (
                  <EyeOff className="mr-1 h-4 w-4" aria-hidden />
                ) : (
                  <Eye className="mr-1 h-4 w-4" aria-hidden />
                )}
                {showPasswords ? "Скрыть пароли" : "Показать пароли"}
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <p className="text-sm text-muted-foreground">
              Вышли с чужого устройства и забыли выйти? Завершите все сессии, кроме этой.
            </p>
            <ConfirmDelete
              subject="сессии"
              question="Завершить все другие сессии?"
              detail="Текущая сессия останется активной. На других устройствах придётся войти заново."
              onConfirm={() => revokeSessions.mutate()}
              isPending={revokeSessions.isPending}
              variant="outline"
              ariaLabel="Выйти на всех других устройствах"
              actionLabel="Завершить"
            >
              Выйти на всех других устройствах
            </ConfirmDelete>
          </div>
        </CardContent>
      </Card>

      {canDelete && (
        <Card>
          <CardHeader>
            <CardTitle>Доступ: сотрудники и роли</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Публичной регистрации нет. Создайте аккаунт и передайте сотруднику email и
              пароль. Сервер применяет новую роль немедленно: «Наблюдатель» только читает,
              «Менеджер» пишет без удаления, «Администратор» управляет всем, включая
              настройки и доступы.
            </p>
            <form
              className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_10rem_auto] lg:items-end"
              onSubmit={(event) => {
                event.preventDefault()
                createUser.mutate({
                  name: newUserName,
                  email: newUserEmail,
                  password: newUserPassword,
                  role: newUserRole,
                })
              }}
            >
              <div className="grid gap-2">
                <Label htmlFor="user-name">Имя</Label>
                <Input
                  id="user-name"
                  value={newUserName}
                  onChange={(event) => setNewUserName(event.target.value)}
                  autoComplete="off"
                  required
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="user-email">Email</Label>
                <Input
                  id="user-email"
                  type="email"
                  value={newUserEmail}
                  onChange={(event) => setNewUserEmail(event.target.value)}
                  autoComplete="off"
                  required
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="user-password">Пароль</Label>
                <Input
                  id="user-password"
                  type="password"
                  value={newUserPassword}
                  onChange={(event) => setNewUserPassword(event.target.value)}
                  autoComplete="new-password"
                  minLength={8}
                  required
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="user-role">Роль</Label>
                <Select
                  value={newUserRole}
                  onValueChange={(next: string | null) =>
                    setNewUserRole((next ?? "VIEWER") as UserRole)
                  }
                  items={userRoleLabels}
                >
                  <SelectTrigger id="user-role" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(userRoleLabels) as UserRole[]).map((role) => (
                      <SelectItem key={role} value={role}>
                        {userRoleLabels[role]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button type="submit" disabled={createUser.isPending}>
                <Plus className="mr-2 h-4 w-4" />
                {createUser.isPending ? "Создаю…" : "Добавить"}
              </Button>
            </form>

            <div className="space-y-2">
              {usersLoading ? (
                <p className="text-sm text-muted-foreground">Загрузка…</p>
              ) : (
                users.map((user) => (
                  <div
                    key={user.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 font-medium">
                        <span className="[overflow-wrap:anywhere]">{user.name}</span>
                        {user.id === me?.id && <Badge variant="secondary">Это вы</Badge>}
                        {user.disabledAt && <Badge variant="outline">Отключён</Badge>}
                      </div>
                      <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {user.email}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Label htmlFor={`user-role-${user.id}`} className="text-xs text-muted-foreground">
                        Роль
                      </Label>
                      <Select
                        value={user.role}
                        onValueChange={(next: string | null) =>
                          next && setUserRole.mutate({ id: user.id, role: next as UserRole })
                        }
                        items={userRoleLabels}
                        disabled={user.id === me?.id || setUserRole.isPending}
                      >
                        <SelectTrigger id={`user-role-${user.id}`} className="w-44">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(Object.keys(userRoleLabels) as UserRole[]).map((role) => (
                            <SelectItem key={role} value={role}>
                              {userRoleLabels[role]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {user.id !== me?.id && (
                        <ResetPasswordDialog userId={user.id} userName={user.name} />
                      )}
                      {user.disabledAt ? (
                        <Button
                          size="icon"
                          variant="outline"
                          aria-label={`Включить «${user.name}»`}
                          disabled={setUserActive.isPending}
                          onClick={() => setUserActive.mutate({ id: user.id, active: true })}
                        >
                          <UserCheck className="h-4 w-4" />
                        </Button>
                      ) : (
                        <ConfirmDelete
                          subject="сотрудника"
                          name={user.name}
                          question={`Отключить «${user.name}»?`}
                          detail="Открытая вкладка потеряет доступ сразу, вход будет отказан. Записи сотрудника в CRM останутся."
                          onConfirm={() => setUserActive.mutate({ id: user.id, active: false })}
                          isPending={setUserActive.isPending}
                          size="icon"
                          variant="outline"
                          ariaLabel={`Отключить «${user.name}»`}
                          actionLabel="Отключить"
                        >
                          <Ban className="h-4 w-4" />
                        </ConfirmDelete>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {canDelete && (
        <Card>
          <CardHeader>
            <CardTitle>Новый этап</CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-3 sm:flex sm:flex-wrap sm:items-end"
              onSubmit={(event) => {
                event.preventDefault()
                if (!newName.trim()) return
                createStage.mutate({
                  name: newName.trim(),
                  color: newColor,
                  kind: newKind,
                  order: stages.length,
                })
              }}
            >
              <div className="grid gap-2 sm:min-w-0 sm:flex-1">
                <Label htmlFor="stage-name">Название</Label>
                <Input
                  id="stage-name"
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  placeholder="Например: Оплата"
                  required
                />
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <div className="grid gap-2">
                  <Label htmlFor="stage-kind">Тип</Label>
                  <Select
                    value={newKind}
                    onValueChange={(next: string | null) => setNewKind((next ?? "OPEN") as StageKind)}
                    items={stageKindLabels}
                  >
                    <SelectTrigger id="stage-kind" className="w-40">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(stageKindLabels) as StageKind[]).map((kind) => (
                        <SelectItem key={kind} value={kind}>
                          {stageKindLabels[kind]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="stage-color">Цвет</Label>
                  <input
                    id="stage-color"
                    type="color"
                    value={newColor}
                    onChange={(event) => setNewColor(event.target.value)}
                    className="h-9 w-16 cursor-pointer rounded-md border bg-transparent"
                  />
                </div>
                <Button type="submit" disabled={createStage.isPending}>
                  <Plus className="mr-2 h-4 w-4" />
                  Добавить
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Этапы воронки ({stagesFailed || isLoading ? "—" : stages.length})</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Загрузка…</p>
          ) : stagesFailed ? (
            <QueryError subject="этапы воронки" onRetry={refetchStages} />
          ) : (
            stages.map((stage, index) => (
              <div
                key={stage.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className="h-4 w-4 shrink-0 rounded-full bg-muted-foreground"
                    style={(() => {
                      const c = editingId === stage.id ? editColor : stage.color
                      return c ? { backgroundColor: c } : undefined
                    })()}
                  />
                  {editingId === stage.id ? (
                    <div className="flex flex-1 flex-wrap items-center gap-2">
                      <Input
                        value={editName}
                        onChange={(event) => setEditName(event.target.value)}
                        className="w-48"
                      />
                      <input
                        type="color"
                        value={editColor}
                        onChange={(event) => setEditColor(event.target.value)}
                        className="h-9 w-12 cursor-pointer rounded-md border bg-transparent"
                      />
                      <Select
                        value={editKind}
                        onValueChange={(next: string | null) => setEditKind((next ?? "OPEN") as StageKind)}
                        items={stageKindLabels}
                      >
                        <SelectTrigger aria-label="Тип этапа" className="w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(Object.keys(stageKindLabels) as StageKind[]).map((kind) => (
                            <SelectItem key={kind} value={kind}>
                              {stageKindLabels[kind]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        size="sm"
                        disabled={updateStage.isPending}
                        onClick={() =>
                          updateStage.mutate({
                            id: stage.id,
                            name: editName.trim(),
                            color: editColor,
                            kind: editKind,
                          })
                        }
                      >
                        <Save className="mr-1 h-4 w-4" />
                        Сохранить
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>
                        <X className="mr-1 h-4 w-4" />
                        Отмена
                      </Button>
                    </div>
                  ) : (
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium [overflow-wrap:anywhere]">{stage.name}</span>
                        {stage.kind !== "OPEN" && (
                          <Badge variant="secondary">{stageKindLabels[stage.kind]}</Badge>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Сделок на этапе: {stage.deals.length}
                      </div>
                    </div>
                  )}
                </div>

                {canDelete && editingId !== stage.id && (
                  <div className="flex items-center gap-1">
                    <Button size="icon" variant="ghost" aria-label={`Переместить этап «${stage.name}» выше`} disabled={index === 0 || reorder.isPending} onClick={() => move(index, -1)}>
                      <ChevronUp className="h-4 w-4" />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={`Переместить этап «${stage.name}» ниже`} disabled={index === stages.length - 1 || reorder.isPending} onClick={() => move(index, 1)}>
                      <ChevronDown className="h-4 w-4" />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label={`Изменить этап «${stage.name}»`} onClick={() => startEdit(stage)}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Удалить этап «${stage.name}»`}
                      disabled={stage.deals.length > 0 || removeStage.isPending}
                      onClick={() => removeStage.mutate({ id: stage.id })}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
            ))
          )}
          <p className="pt-2 text-xs text-muted-foreground">
            Этап нельзя удалить, пока на нём есть сделки. Порядок определяет колонки на воронке.
            Тип «Успех» или «Провал» задаёт статус сделки при переносе — имя этапа можно менять
            свободно. Смена типа обновит статусы сделок, которые уже стоят на этапе.
          </p>
        </CardContent>
      </Card>

      {canDelete && (
        <Card>
          <CardHeader>
            <CardTitle>Поля: {customEntityTypeLabels[fieldEntityType].toLowerCase()}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="mb-4 flex flex-wrap gap-2">
              {(Object.keys(customEntityTypeLabels) as CustomEntityType[]).map((entityType) => (
                <Button
                  key={entityType}
                  type="button"
                  size="sm"
                  variant={fieldEntityType === entityType ? "secondary" : "ghost"}
                  onClick={() => switchFieldEntityType(entityType)}
                >
                  {customEntityTypeLabels[entityType]}
                </Button>
              ))}
            </div>
            <form className="grid gap-3" onSubmit={submitCreateField}>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor="field-name">Название</Label>
                  <Input
                    id="field-name"
                    value={newFieldName}
                    onChange={(event) => setNewFieldName(event.target.value)}
                    placeholder="Например: Площадь, м²"
                    required
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="field-type">Тип</Label>
                  <Select
                    value={newFieldType}
                    onValueChange={(next: string) => setNewFieldType(next as CustomFieldType)}
                    items={{ TEXT: "Текст", NUMBER: "Число", DATE: "Дата", SELECT: "Список" }}
                  >
                    <SelectTrigger id="field-type" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="TEXT">Текст</SelectItem>
                      <SelectItem value="NUMBER">Число</SelectItem>
                      <SelectItem value="DATE">Дата</SelectItem>
                      <SelectItem value="SELECT">Список</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {newFieldType === "SELECT" && (
                <div className="grid gap-2">
                  <Label htmlFor="field-options">Варианты (каждый с новой строки)</Label>
                  <Textarea
                    id="field-options"
                    value={newFieldOptions}
                    onChange={(event) => setNewFieldOptions(event.target.value)}
                    placeholder={"Квартира\nДом"}
                    rows={3}
                  />
                </div>
              )}
              <div>
                <Button type="submit" disabled={createField.isPending}>
                  <Plus className="mr-2 h-4 w-4" />
                  Добавить поле
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>
            Поля ({customEntityTypeLabels[fieldEntityType]}): {fieldsFailed || fieldsLoading ? "—" : fields.length}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {fieldsLoading ? (
            <p className="text-sm text-muted-foreground">Загрузка…</p>
          ) : fieldsFailed ? (
            <QueryError subject="кастомные поля" onRetry={refetchFields} />
          ) : fields.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Полей пока нет — сделка собирается из базовых свойств
            </p>
          ) : (
            fields.map((field, index) => (
              <div
                key={field.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
              >
                {editingFieldId === field.id ? (
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <Input
                      value={editFieldLabel}
                      onChange={(event) => setEditFieldLabel(event.target.value)}
                      className="max-w-64"
                    />
                    {field.type === "SELECT" && (
                      <Textarea
                        value={editFieldOptions}
                        onChange={(event) => setEditFieldOptions(event.target.value)}
                        placeholder={"Квартира\nДом"}
                        rows={3}
                      />
                    )}
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        disabled={updateField.isPending}
                        onClick={() =>
                          updateField.mutate({
                            id: field.id,
                            label: editFieldLabel.trim(),
                            ...(field.type === "SELECT" && {
                              options: parseOptions(editFieldOptions),
                            }),
                          })
                        }
                      >
                        <Save className="mr-1 h-4 w-4" />
                        Сохранить
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditingFieldId(null)}>
                        <X className="mr-1 h-4 w-4" />
                        Отмена
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{field.label}</span>
                      <Badge variant="secondary">{customFieldTypeLabels[field.type]}</Badge>
                    </div>
                    {field.type === "SELECT" && (
                      <div className="text-xs text-muted-foreground">
                        Варианты: {fieldOptions(field.options).join(", ") || "—"}
                      </div>
                    )}
                  </div>
                )}

                {editingFieldId !== field.id && (
                  <div className="flex items-center gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Переместить поле «${field.label}» выше`}
                      disabled={index === 0 || shiftField.isPending}
                      onClick={() => moveField(index, -1)}
                    >
                      <ChevronUp className="h-4 w-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Переместить поле «${field.label}» ниже`}
                      disabled={index === fields.length - 1 || shiftField.isPending}
                      onClick={() => moveField(index, 1)}
                    >
                      <ChevronDown className="h-4 w-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Изменить поле «${field.label}»`}
                      onClick={() => startFieldEdit(field)}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <ConfirmDelete
                      subject="поле"
                      name={field.label}
                      detail={`Сохранённые значения поля будут удалены во всех записях типа «${customEntityTypeLabels[field.entityType]}». Действие необратимо.`}
                      onConfirm={() => removeField.mutate({ id: field.id })}
                      isPending={removeField.isPending}
                      size="icon"
                      variant="ghost"
                      ariaLabel={`Удалить поле «${field.label}»`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </ConfirmDelete>
                  </div>
                )}
              </div>
            ))
          )}
          {fieldPage && fieldPage.total > fieldPage.items.length && (
            <p className="text-xs text-muted-foreground">
              Показаны {fieldPage.items.length} из {fieldPage.total} полей — остальные вне
              первой страницы, их порядок правьте после того, как уберёте лишние поля.
            </p>
          )}
          <p className="pt-2 text-xs text-muted-foreground">
            Поля появляются в формах и карточках выбранной сущности. Тип после создания не
            меняется (нужен другой — удалите поле и создайте заново); значения хранятся до
            удаления поля или записи. Порядок задаёт следование в формах.
          </p>
        </CardContent>
      </Card>
    </div>
  )
}
