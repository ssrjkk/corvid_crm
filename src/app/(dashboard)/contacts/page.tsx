"use client"

import { useMemo, useState } from "react"
import { trpc } from "@/lib/trpc/client"
import { QueryError } from "@/components/query-error"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { RecordCardTitle } from "@/components/record-card-title"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { FilterSheet } from "@/components/filter-sheet"
import { Plus, Mail, Phone, Download, Trash2 } from "lucide-react"
import { ConfirmDelete } from "@/components/confirm-delete"
import { toast } from "sonner"
import { downloadCsv } from "@/lib/csv"
import { dayInRange, isoLocalDay } from "@/lib/labels"
import { ImportCsvButton } from "@/components/import-csv-button"
import { usePermissions } from "@/lib/use-permissions"
import { CustomFieldsEditor, collectCustomFields, type CustomFieldValues } from "@/components/custom-fields-editor"

export default function ContactsPage() {
  const { canWrite, canDelete } = usePermissions()
  const [open, setOpen] = useState(false)
  const [firstName, setFirstName] = useState("")
  const [lastName, setLastName] = useState("")
  const [email, setEmail] = useState("")
  const [phone, setPhone] = useState("")
  const [customValues, setCustomValues] = useState<CustomFieldValues>({})
  const [companyFilter, setCompanyFilter] = useState("ALL")
  const [dateFrom, setDateFrom] = useState("")
  const [dateTo, setDateTo] = useState("")
  
  const utils = trpc.useUtils()
  const { data: contacts, isLoading, isError, refetch } = trpc.contacts.getAll.useQuery()
  const { data: companies = [], isError: companiesFailed, refetch: refetchCompanies } = trpc.companies.getAll.useQuery()
  const createContact = trpc.contacts.create.useMutation({
    onSuccess: () => {
      utils.contacts.getAll.invalidate()
      setOpen(false)
      setFirstName("")
      setLastName("")
      setEmail("")
      setPhone("")
      setCustomValues({})
      toast.success("Контакт создан")
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    createContact.mutate({
      firstName,
      lastName: lastName || undefined,
      email: email || undefined,
      phone: phone || undefined,
      fields: collectCustomFields(customValues),
    })
  }

  const deleteContact = trpc.contacts.delete.useMutation({
    onSuccess: () => {
      utils.contacts.getAll.invalidate()
      utils.companies.getAll.invalidate()
      toast.success("Контакт удалён")
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })

  const filteredContacts = useMemo(() => {
    return contacts?.filter((contact) => {
      if (companyFilter !== "ALL" && contact.companyId !== companyFilter) return false
      if (!dayInRange(isoLocalDay(contact.createdAt), dateFrom, dateTo)) return false
      return true
    })
  }, [contacts, companyFilter, dateFrom, dateTo])

  const activeFilterCount = [
    companyFilter !== "ALL",
    Boolean(dateFrom),
    Boolean(dateTo),
  ].filter(Boolean).length

  const resetFilters = () => {
    setCompanyFilter("ALL")
    setDateFrom("")
    setDateTo("")
  }

  const exportCsv = () => {
    downloadCsv("contacts.csv", [
      ["Имя", "Фамилия", "Email", "Телефон", "Должность", "Компания", "Добавлен"],
      ...(filteredContacts ?? []).map((contact) => [
        contact.firstName,
        contact.lastName ?? "",
        contact.email ?? "",
        contact.phone ?? "",
        contact.position ?? "",
        contact.company?.name ?? "",
        isoLocalDay(contact.createdAt),
      ]),
    ])
    toast.success("CSV экспортирован")
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Контакты</h1>
          <p className="text-muted-foreground">База контактов</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={exportCsv}>
            <Download className="mr-2 h-4 w-4" />
            CSV
          </Button>
          <ImportCsvButton
            label="Импорт CSV"
            importRow={async (cells) =>
              createContact.mutateAsync({
                firstName: cells[0]?.trim() || "",
                lastName: cells[1]?.trim() || undefined,
                email: cells[2]?.trim() || undefined,
                phone: cells[3]?.trim() || undefined,
              })
            }
            onDone={() => utils.contacts.getAll.invalidate()}
          />
          <FilterSheet activeCount={activeFilterCount} onReset={resetFilters}>
            <div className="grid gap-2">
              <Label htmlFor="contacts-company-filter">Компания</Label>
              <Select
                value={companyFilter}
                onValueChange={(next: string) => setCompanyFilter(next)}
                items={{
                  ALL: "Все компании",
                  ...Object.fromEntries(companies.map((company) => [company.id, company.name])),
                }}
              >
                <SelectTrigger id="contacts-company-filter" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">Все компании</SelectItem>
                  {companies.map((company) => (
                    <SelectItem key={company.id} value={company.id}>
                      {company.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {companiesFailed && (
                <QueryError
                  subject="компании"
                  detail="Фильтр по компании пуст из-за сбоя запроса, а не потому что компаний нет."
                  onRetry={refetchCompanies}
                />
              )}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="contacts-date-from">Добавлен с</Label>
                <Input
                  id="contacts-date-from"
                  type="date"
                  value={dateFrom}
                  onChange={(event) => setDateFrom(event.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="contacts-date-to">Добавлен по</Label>
                <Input
                  id="contacts-date-to"
                  type="date"
                  value={dateTo}
                  onChange={(event) => setDateTo(event.target.value)}
                />
              </div>
            </div>
          </FilterSheet>
          <Dialog open={open} onOpenChange={setOpen}>
          {canWrite && (
            <DialogTrigger render={<Button />}>
              <Plus className="mr-2 h-4 w-4" />
              Добавить контакт
            </DialogTrigger>
          )}
          <DialogContent>
            <form onSubmit={handleSubmit}>
              <DialogHeader>
                <DialogTitle>Добавить контакт</DialogTitle>
                <DialogDescription>Создайте новый контакт</DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-4">
                <div className="grid gap-2">
                  <Label htmlFor="firstName">Имя *</Label>
                  <Input id="firstName" value={firstName} onChange={(e) => setFirstName(e.target.value)} required />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="lastName">Фамилия</Label>
                  <Input id="lastName" value={lastName} onChange={(e) => setLastName(e.target.value)} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="email">Email</Label>
                  <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="phone">Телефон</Label>
                  <Input id="phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
                </div>
                <CustomFieldsEditor entityType="CONTACT" values={customValues} onChange={setCustomValues} />
              </div>
              <DialogFooter>
                <Button type="submit" disabled={createContact.isPending}>
                  {createContact.isPending ? "Создание..." : "Создать"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        </div>
      </div>

      {isLoading ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Загрузка…</p>
      ) : isError ? (
        <QueryError subject="контакты" onRetry={refetch} />
      ) : (
        <>
          {filteredContacts?.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {activeFilterCount > 0
                ? "Нет контактов по выбранным фильтрам"
                : "Контактов пока нет — добавьте первый"}
            </p>
          )}
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {filteredContacts?.map((contact) => {
              const displayName = [contact.firstName, contact.lastName].filter(Boolean).join(" ")
              return (
            <Card key={contact.id} className="min-w-0">
              <CardHeader className="min-w-0">
                <RecordCardTitle
                  text={displayName}
                  href={`/contacts/${contact.id}`}
                />
                {contact.position && (
                  <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                    {contact.position}
                  </p>
                )}
              </CardHeader>
              <CardContent className="min-w-0 space-y-2">
                {contact.email && (
                  <div className="flex min-w-0 items-center gap-2 text-sm">
                    <Mail className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 break-all">{contact.email}</span>
                  </div>
                )}
                {contact.phone && (
                  <div className="flex min-w-0 items-center gap-2 text-sm">
                    <Phone className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 break-all">{contact.phone}</span>
                  </div>
                )}
                {contact.company && (
                  <div className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                    {contact.company.name}
                  </div>
                )}
                {canDelete && (
                  <ConfirmDelete
                    subject="контакт"
                    name={displayName}
                    ariaLabel={`Удалить контакт ${displayName}`}
                    detail="Сделки и активности потеряют привязку к контакту, его кастомные поля будут удалены."
                    onConfirm={() => deleteContact.mutate({ id: contact.id })}
                    isPending={deleteContact.isPending}
                  >
                    <Trash2 className="mr-1 h-3 w-3" />
                    Удалить
                  </ConfirmDelete>
                )}
              </CardContent>
            </Card>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
