"use client"

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Command } from "cmdk"
import {
  Activity,
  Building2,
  CalendarDays,
  CheckSquare,
  FolderKanban,
  Handshake,
  Inbox,
  KanbanSquare,
  LayoutDashboard,
  ReceiptText,
  Search,
  Users,
} from "lucide-react"
import { trpc } from "@/lib/trpc/client"
import { QueryError } from "@/components/query-error"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"

const quickLinks = [
  { href: "/dashboard", label: "Дашборд", icon: LayoutDashboard },
  { href: "/pipeline", label: "Воронка", icon: KanbanSquare },
  { href: "/deals", label: "Сделки", icon: Handshake },
  { href: "/leads", label: "Заявки", icon: Inbox },
  { href: "/invoices", label: "Счета", icon: ReceiptText },
  { href: "/contacts", label: "Контакты", icon: Users },
  { href: "/companies", label: "Компании", icon: Building2 },
  { href: "/tasks", label: "Задачи", icon: CheckSquare },
  { href: "/projects", label: "Проекты", icon: FolderKanban },
  { href: "/activities", label: "Активности", icon: Activity },
  { href: "/calendar", label: "Календарь", icon: CalendarDays },
]

/**
 * Замер живой сборки 30.11.2026 (`e2e/palette.spec.ts`) показал четыре дефекта:
 * после Escape, клика по подложке и выбора пункта фокус падал в <body> (Tab снова
 * вёл на бренд «Corvid»); пустой результат не имел live-области и не объявлялся;
 * Ctrl+K на русской раскладке не работал (event.key = «л», а не «k»); у триггера не
 * было aria-haspopup/aria-expanded. Пятый — «Ничего не найдено» при отвалившихся
 * данных (шаг с отвалившимся tRPC в `e2e/palette.spec.ts`), тот же класс лжи, что verso V12.
 *
 * Контракт фокуса после закрытия двухчастный (#167 + #171): Escape и подложка
 * возвращают фокус на открывший элемент, а ВЫБОР ПУНКТА — на заголовок новой
 * страницы (main h1, а без него на main): скринридер объявляет «Счета», и Tab
 * продолжается уже из содержимого, а не из сайдбара старой страницы.
 * Base UI изолирует фон через inert и aria-modal не ставит — атрибут явный.
 */
export function CommandMenu({ onNavigate }: { onNavigate?: () => void }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [querySearch, setQuerySearch] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => setQuerySearch(search.trim()), 200)
    return () => clearTimeout(timer)
  }, [search])
  const [resultCount, setResultCount] = useState(0)
  // Вооружается выбором пункта (#171), гасится фокусом на новой странице.
  const [focusArmed, setFocusArmed] = useState(false)
  const routeBeforeSelect = useRef("")
  const router = useRouter()
  const liveId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const searchInput = { take: 20, skip: 0, search: querySearch || undefined }
  const queryOptions = { enabled: open, placeholderData: undefined }
  const { data: dealPage, isLoading: dealsLoading, isError: dealsFailed, refetch: refetchDeals } = trpc.deals.getAll.useQuery(searchInput, queryOptions)
  const { data: contactPage, isLoading: contactsLoading, isError: contactsFailed, refetch: refetchContacts } = trpc.contacts.getAll.useQuery(searchInput, queryOptions)
  const { data: companyPage, isLoading: companiesLoading, isError: companiesFailed, refetch: refetchCompanies } = trpc.companies.getAll.useQuery(searchInput, queryOptions)
  const { data: invoicePage, isLoading: invoicesLoading, isError: invoicesFailed, refetch: refetchInvoices } = trpc.invoices.getAll.useQuery(searchInput, queryOptions)
  const searchPending = querySearch !== search.trim() || dealsLoading || contactsLoading || companiesLoading || invoicesLoading
  const deals = useMemo(() => searchPending ? [] : dealPage?.items ?? [], [dealPage, searchPending])
  const contacts = useMemo(() => searchPending ? [] : contactPage?.items ?? [], [contactPage, searchPending])
  const companies = useMemo(() => searchPending ? [] : companyPage?.items ?? [], [companyPage, searchPending])
  const invoices = useMemo(() => searchPending ? [] : invoicePage?.items ?? [], [invoicePage, searchPending])
  const searchFailed = dealsFailed || contactsFailed || companiesFailed || invoicesFailed
  const hasMore = [dealPage, contactPage, companyPage, invoicePage].some((page) => page && page.total > page.items.length)

  const openPalette = useCallback(() => {
    // «Куда вернуться» — то, что было в фокусе, а не всегда триггер: палитру
    // открывают и ⌘K из середины списка.
    const active = document.activeElement
    openerRef.current =
      active instanceof HTMLElement && active !== document.body ? active : triggerRef.current
    setSearch("")
    setQuerySearch("")
    setOpen(true)
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return
      // code, а не key: на русской раскладке тот же физический клавиш приходит
      // как key="л" при code="KeyK" (замер: ruLayoutOpens=false).
      if (event.code === "KeyK" || event.key.toLowerCase() === "k") {
        event.preventDefault()
        if (open) setOpen(false)
        else openPalette()
      }
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [open, openPalette])

  /**
   * Фильтр пересобирает сам cmdk — читаем его DOM, а не считаем совпадения своим
   * matcher'ом: объявить надо ровно то, что пользователь видит, иначе live-регион
   * соврёт так же, как врал пустой список.
   */
  useEffect(() => {
    const root = inputRef.current?.closest("[cmdk-root]")
    if (!open || !root) return
    const read = () => {
      let visible = 0
      for (const item of root.querySelectorAll("[cmdk-item]")) {
        const box = item.getBoundingClientRect()
        if (box.width > 0 && box.height > 0) visible += 1
      }
      setResultCount(visible)
    }
    read()
    const observer = new MutationObserver(read)
    observer.observe(root, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [open, search, searchFailed, deals, contacts, companies, invoices])

  const hasQuery = search.trim().length > 0
  const emptyLabel =
    searchFailed && hasQuery
      ? "Нет совпадений в разделах навигации: данные для поиска не загрузились"
      : searchPending ? "Поиск…" : "Ничего не найдено"
  const liveStatus = !open
    ? ""
    : searchPending ? "Поиск…" : resultCount > 0
      ? `Результатов: ${resultCount}`
      : hasQuery
        ? emptyLabel
        : ""

  const go = (href: string) => {
    // #171: путь до перехода нужен, чтобы отличить приезд новой страницы от
    // перерисовки старой — location.pathname обновляется в момент push,
    // контент (и h1) приезжает позже, поэтому ждём его рамкой rAF.
    routeBeforeSelect.current = window.location.pathname
    setFocusArmed(true)
    setOpen(false)
    onNavigate?.()
    router.push(href)
  }

  /**
   * Без usePathname: палитра не завёрнута в Suspense, а хук вне Suspense валит
   * prerender (грабль №1 SKILL) — смену маршрута читаем из location в rAF-рамке.
   * Ждём не только смены пути, но и демонтажа диалога: он уезжает с анимацией
   * ~200 мс, и его finalFocus возвращает фокус на открывший элемент УЖЕ после
   * появления h1 — сфокусировать заголовок раньше значило бы проиграть эту
   * гонку. Потолок 240 кадров: при недоступной сети фокус остаётся там, куда
   * его вернул finalFocus, — это поведение #167, регрессии нет.
   */
  useEffect(() => {
    if (!focusArmed) return
    let frames = 0
    const tick = () => {
      const navigated = window.location.pathname !== routeBeforeSelect.current
      const dialogGone = !document.querySelector('[role="dialog"]')
      if (!navigated || !dialogGone) {
        if (++frames < 240) requestAnimationFrame(tick)
        else setFocusArmed(false)
        return
      }
      const h1 = document.querySelector<HTMLElement>("main h1")
      if (h1) {
        h1.tabIndex = -1
        h1.focus()
        setFocusArmed(false)
        return
      }
      // Детальные страницы без h1: фокус на сам main — новая страница всё равно
      // получает фокус, Tab продолжается уже из неё.
      const main = document.querySelector<HTMLElement>("main")
      if (main) {
        main.tabIndex = -1
        main.focus()
        setFocusArmed(false)
        return
      }
      if (++frames < 240) requestAnimationFrame(tick)
      else setFocusArmed(false)
    }
    requestAnimationFrame(tick)
  })

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={openPalette}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-lg border border-sidebar-border bg-sidebar-accent/40 px-3 py-2 text-sm text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
      >
        <Search className="h-4 w-4" />
        Поиск…
        <kbd className="ml-auto hidden rounded border border-sidebar-border bg-sidebar-accent/60 px-1.5 py-0.5 text-[10px] font-medium lg:inline-block">Ctrl K</kbd>
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="overflow-hidden p-0 sm:max-w-xl"
          showCloseButton={false}
          // Base UI ставит inert на фон, но aria-modal не ставит (в node_modules
          // его нет) — для APG-контракта модального диалога атрибут явный.
          aria-modal="true"
          // Без этого фокус после закрыжения остаётся в <body> (замер всех трёх
          // путей: Escape, подложка, выбор пункта).
          finalFocus={() =>
            openerRef.current?.isConnected ? openerRef.current : triggerRef.current
          }
        >
          <DialogTitle className="sr-only">Глобальный поиск</DialogTitle>
          <DialogDescription className="sr-only">
            Поиск по сделкам, контактам и компаниям
          </DialogDescription>
          {/* Живой ответ на фильтрацию: cmdk меняет список молча, и без этой
              области скринридер не сообщает ни «ничего не найдено», ни число
              совпадений. Вне Command.List — иначе собственная правка текста
              попала бы в наблюдаемое дерево и зациклила MutationObserver. */}
          <p id={liveId} role="status" aria-live="polite" className="sr-only">
            {liveStatus}
          </p>
          <Command
            className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground"
            loop
          >
            <div className="flex items-center gap-2 border-b px-3">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
              <Command.Input
                ref={inputRef}
                autoFocus
                aria-label="Глобальный поиск"
                aria-describedby={liveId}
                value={search}
                onValueChange={setSearch}
                placeholder="Сделки, контакты, компании…"
                className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
            </div>
            {searchFailed && (
              <div className="border-b px-2 py-2">
                <QueryError
                  subject="данные для поиска"
                  detail="Сейчас ищется только по разделам навигации."
                  onRetry={() => {
                    refetchDeals()
                    refetchContacts()
                    refetchCompanies()
                    refetchInvoices()
                  }}
                />
              </div>
            )}
            <Command.List className="max-h-[360px] overflow-y-auto p-2">
              <Command.Empty className="py-8 text-center text-sm text-muted-foreground">
                {emptyLabel}
              </Command.Empty>

              <Command.Group heading="Навигация">
                {quickLinks.map((link) => {
                  const Icon = link.icon
                  return (
                    <Command.Item
                      key={link.href}
                      value={`навигация ${link.label}`}
                      onSelect={() => go(link.href)}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm aria-selected:bg-accent"
                    >
                      <Icon className="h-4 w-4 text-muted-foreground" />
                      {link.label}
                    </Command.Item>
                  )
                })}
              </Command.Group>

              {deals.length > 0 && (
                <Command.Group heading="Сделки">
                  {deals.map((deal) => (
                    <Command.Item
                      key={deal.id}
                      value={`сделка ${deal.title} ${deal.company?.name ?? ""}`}
                      onSelect={() => go(`/deals/${deal.id}`)}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm aria-selected:bg-accent"
                    >
                      <Handshake className="h-4 w-4 text-muted-foreground" />
                      <span className="truncate">{deal.title}</span>
                      {deal.company && (
                        <span className="ml-auto truncate text-xs text-muted-foreground">
                          {deal.company.name}
                        </span>
                      )}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              {contacts.length > 0 && (
                <Command.Group heading="Контакты">
                  {contacts.map((contact) => (
                    <Command.Item
                      key={contact.id}
                      value={`контакт ${contact.firstName} ${contact.lastName ?? ""} ${contact.email ?? ""}`}
                      onSelect={() => go(`/contacts/${contact.id}`)}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm aria-selected:bg-accent"
                    >
                      <Users className="h-4 w-4 text-muted-foreground" />
                      <span className="truncate">
                        {contact.firstName} {contact.lastName}
                      </span>
                      {contact.company && (
                        <span className="ml-auto truncate text-xs text-muted-foreground">
                          {contact.company.name}
                        </span>
                      )}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              {invoices.length > 0 && (
                <Command.Group heading="Счета">
                  {invoices.map((invoice) => (
                    <Command.Item
                      key={invoice.id}
                      value={`счёт ${invoice.number} ${invoice.company?.name ?? ""}`}
                      onSelect={() => go(`/invoices/${invoice.id}`)}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm aria-selected:bg-accent"
                    >
                      <ReceiptText className="h-4 w-4 text-muted-foreground" />
                      <span className="truncate">{invoice.number}</span>
                      {invoice.company && (
                        <span className="ml-auto truncate text-xs text-muted-foreground">
                          {invoice.company.name}
                        </span>
                      )}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}

              {companies.length > 0 && (
                <Command.Group heading="Компании">
                  {companies.map((company) => (
                    <Command.Item
                      key={company.id}
                      value={`компания ${company.name} ${company.email ?? ""}`}
                      onSelect={() => go(`/companies/${company.id}`)}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm aria-selected:bg-accent"
                    >
                      <Building2 className="h-4 w-4 text-muted-foreground" />
                      <span className="truncate">{company.name}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
            </Command.List>
            {!searchPending && !searchFailed && hasMore && (
              <p className="border-t px-3 py-2 text-xs text-muted-foreground">Показаны первые 20 совпадений каждого типа. Уточните запрос.</p>
            )}
          </Command>
        </DialogContent>
      </Dialog>
    </>
  )
}
