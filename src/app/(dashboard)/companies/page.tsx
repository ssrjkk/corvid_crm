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
import { FilterSheet } from "@/components/filter-sheet"
import { Plus, Building2, Mail, Phone, Download, Trash2 } from "lucide-react"
import { ConfirmDelete } from "@/components/confirm-delete"
import { toast } from "sonner"
import { usePermissions } from "@/lib/use-permissions"
import { downloadCsv } from "@/lib/csv"
import { dayInRange, isoLocalDay } from "@/lib/labels"
import { ImportCsvButton } from "@/components/import-csv-button"
import { WebsiteLink } from "@/components/website-link"
import { CustomFieldsEditor, collectCustomFields, type CustomFieldValues } from "@/components/custom-fields-editor"

export default function CompaniesPage() {
  const { canWrite, canDelete } = usePermissions()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [phone, setPhone] = useState("")
  const [website, setWebsite] = useState("")
  const [customValues, setCustomValues] = useState<CustomFieldValues>({})
  const [search, setSearch] = useState("")
  const [dateFrom, setDateFrom] = useState("")
  const [dateTo, setDateTo] = useState("")
  
  const utils = trpc.useUtils()
  const { data: companies, isLoading, isError, refetch } = trpc.companies.getAll.useQuery()
  const createCompany = trpc.companies.create.useMutation({
    onSuccess: () => {
      utils.companies.getAll.invalidate()
      setOpen(false)
      setName("")
      setEmail("")
      setPhone("")
      setWebsite("")
      setCustomValues({})
      toast.success("Компания создана")
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    createCompany.mutate({
      name,
      email: email || undefined,
      phone: phone || undefined,
      website: website || undefined,
      fields: collectCustomFields(customValues),
    })
  }

  const deleteCompany = trpc.companies.delete.useMutation({
    onSuccess: () => {
      utils.companies.getAll.invalidate()
      utils.contacts.getAll.invalidate()
      toast.success("Компания удалена")
    },
    onError: (err) => {
      toast.error(err.message)
    },
  })

  const filteredCompanies = useMemo(() => {
    const query = search.trim().toLowerCase()
    return companies?.filter((company) => {
      if (
        query &&
        !company.name.toLowerCase().includes(query) &&
        !(company.email ?? "").toLowerCase().includes(query)
      ) {
        return false
      }
      if (!dayInRange(isoLocalDay(company.createdAt), dateFrom, dateTo)) return false
      return true
    })
  }, [companies, search, dateFrom, dateTo])

  const activeFilterCount = [Boolean(search), Boolean(dateFrom), Boolean(dateTo)].filter(Boolean).length

  const resetFilters = () => {
    setSearch("")
    setDateFrom("")
    setDateTo("")
  }

  const exportCsv = () => {
    const rows = filteredCompanies ?? []
    downloadCsv("companies.csv", [
      ["Название", "Email", "Телефон", "Сайт", "Адрес", "Контактов", "Сделок", "Добавлена"],
      ...rows.map((company) => [
        company.name,
        company.email ?? "",
        company.phone ?? "",
        company.website ?? "",
        company.address ?? "",
        company._count?.contacts ?? 0,
        company._count?.deals ?? 0,
        isoLocalDay(company.createdAt),
      ]),
    ])
    toast.success("CSV экспортирован")
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Компании</h1>
          <p className="text-muted-foreground">Управление компаниями-клиентами</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={exportCsv}>
            <Download className="mr-2 h-4 w-4" />
            CSV
          </Button>
          <ImportCsvButton
            label="Импорт CSV"
            importRow={async (cells) =>
              createCompany.mutateAsync({
                name: cells[0]?.trim() || "",
                email: cells[1]?.trim() || undefined,
                phone: cells[2]?.trim() || undefined,
                website: cells[3]?.trim() || undefined,
              })
            }
            onDone={() => utils.companies.getAll.invalidate()}
          />
          <FilterSheet activeCount={activeFilterCount} onReset={resetFilters}>
            <div className="grid gap-2">
              <Label htmlFor="companies-search">Поиск</Label>
              <Input
                id="companies-search"
                placeholder="Название или email"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="companies-date-from">Добавлена с</Label>
                <Input
                  id="companies-date-from"
                  type="date"
                  value={dateFrom}
                  onChange={(event) => setDateFrom(event.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="companies-date-to">Добавлена по</Label>
                <Input
                  id="companies-date-to"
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
              Добавить компанию
            </DialogTrigger>
          )}
          <DialogContent>
            <form onSubmit={handleSubmit}>
              <DialogHeader>
                <DialogTitle>Добавить компанию</DialogTitle>
                <DialogDescription>Создайте новую компанию</DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-4">
                <div className="grid gap-2">
                  <Label htmlFor="name">Название *</Label>
                  <Input id="name" value={name} onChange={(e) => setName(e.target.value)} required />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="email">Email</Label>
                  <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="phone">Телефон</Label>
                  <Input id="phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="website">Сайт</Label>
                  <Input id="website" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" />
                </div>
                <CustomFieldsEditor entityType="COMPANY" values={customValues} onChange={setCustomValues} />
              </div>
              <DialogFooter>
                <Button type="submit" disabled={createCompany.isPending}>
                  {createCompany.isPending ? "Создание..." : "Создать"}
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
        <QueryError subject="компании" onRetry={refetch} />
      ) : (
        <>
          {filteredCompanies?.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {activeFilterCount > 0
                ? "Нет компаний по выбранным фильтрам"
                : "Компаний пока нет — добавьте первую"}
            </p>
          )}
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {filteredCompanies?.map((company) => (
            <Card key={company.id} className="min-w-0 transition-colors hover:border-primary/40">
              <CardHeader className="min-w-0">
                <RecordCardTitle
                  text={company.name}
                  href={`/companies/${company.id}`}
                  icon={<Building2 className="mt-0.5 h-5 w-5 shrink-0" />}
                />
              </CardHeader>
              <CardContent className="min-w-0 space-y-2">
                {company.email && (
                  <div className="flex min-w-0 items-center gap-2 text-sm">
                    <Mail className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 break-all">{company.email}</span>
                  </div>
                )}
                {company.phone && (
                  <div className="flex min-w-0 items-center gap-2 text-sm">
                    <Phone className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 break-all">{company.phone}</span>
                  </div>
                )}
                {company.website && (
                  <WebsiteLink website={company.website} className="truncate" />
                )}
                <div className="break-words pt-2 text-xs text-muted-foreground">
                  Контактов: {company._count?.contacts || 0} • Сделок: {company._count?.deals || 0}
                </div>
                {canDelete && (
                  <ConfirmDelete
                    subject="компанию"
                    name={company.name}
                    ariaLabel={`Удалить компанию ${company.name}`}
                    detail="Контакты, сделки и активности потеряют привязку к компании, её кастомные поля будут удалены."
                    onConfirm={() => deleteCompany.mutate({ id: company.id })}
                    isPending={deleteCompany.isPending}
                  >
                    <Trash2 className="mr-1 h-3 w-3" />
                    Удалить
                  </ConfirmDelete>
                )}
              </CardContent>
            </Card>
          ))}
          </div>
        </>
      )}
    </div>
  )
}
