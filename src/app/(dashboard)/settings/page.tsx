"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { ChevronDown, ChevronUp, Pencil, Plus, Save, Trash2, X } from "lucide-react"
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
import type { CustomEntityType, CustomFieldType } from "@/generated/prisma/client"
import { usePermissions } from "@/lib/use-permissions"
import { ConfirmDelete } from "@/components/confirm-delete"
import { PICKER_INPUT } from "@/lib/list-limits"

export default function SettingsPage() {
  // Правка этапов воронки — adminProcedure на сервере, гейт в UI должен совпадать.
  const { canDelete } = usePermissions()
  const utils = trpc.useUtils()
  const { data: stages = [], isLoading, isError: stagesFailed, refetch: refetchStages } = trpc.pipeline.getStages.useQuery()

  // <input type="color"> требует hex — это исключение из правила токенов, не UI-хардкод.
  const [newName, setNewName] = useState("")
  const [newColor, setNewColor] = useState("#7c5cff")
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState("")
  const [editColor, setEditColor] = useState("#94a3b8")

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

  const startEdit = (stage: { id: string; name: string; color?: string | null }) => {
    setEditingId(stage.id)
    setEditName(stage.name)
    setEditColor(stage.color ?? "#94a3b8")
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
  const reorderFields = trpc.customFields.reorder.useMutation({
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

  const moveField = (index: number, direction: -1 | 1) => {
    const next = index + direction
    if (next < 0 || next >= fields.length) return
    const ids = fields.map((f) => f.id)
    ;[ids[index], ids[next]] = [ids[next], ids[index]]
    reorderFields.mutate({ ids })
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
        <p className="text-muted-foreground">Этапы воронки, поля и шаблоны бизнеса</p>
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
              <div className="flex items-end gap-3">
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
          <CardTitle>Этапы воронки ({stagesFailed ? "—" : stages.length})</CardTitle>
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
                      <Button
                        size="sm"
                        disabled={updateStage.isPending}
                        onClick={() => updateStage.mutate({ id: stage.id, name: editName.trim(), color: editColor })}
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
                      <div className="font-medium [overflow-wrap:anywhere]">{stage.name}</div>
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
            Поля ({customEntityTypeLabels[fieldEntityType]}): {fieldsFailed ? "—" : fields.length}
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
                      disabled={index === 0 || reorderFields.isPending}
                      onClick={() => moveField(index, -1)}
                    >
                      <ChevronUp className="h-4 w-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Переместить поле «${field.label}» ниже`}
                      disabled={index === fields.length - 1 || reorderFields.isPending}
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
