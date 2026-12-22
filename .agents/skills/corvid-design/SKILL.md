---
name: corvid-design
description: Дизайн-система и UI-стандарты CRM Corvid (Next.js 16, Tailwind v4, shadcn/Base UI, oklch-токены, тёмная тема). Использовать при ЛЮБОЙ работе над интерфейсом, вёрсткой, компонентами, темами, шрифтами, цветами или новыми страницами/виджетами Corvid — даже если пользователь просто говорит «сделай красиво», «стильно», «улучши UI», «добавь экран».
---

# Corvid Design System

Corvid — CRM для фриланса. Бренд: ворон → айдентика «ворон на бумаге» (V35, единая с сайтом):
тёплая бумага, чернила, вороний отлив (petrol) как фирменный штрих, много воздуха,
минимум бордеров, Linear-подобная сдержанность.
Стек: Next.js 16 (App Router, Cache Components), Tailwind v4, shadcn-токены + Base UI,
Unbounded + IBM Plex Sans + IBM Plex Mono (все latin+cyrillic), recharts, sonner, next-themes.

## Токены — единственный источник стиля

Никогда не хардкодь цвета вне `globals.css`. Все цвета — семантические oklch-токены
(`--background`, `--primary`, `--sidebar-*`, `--chart-*` …). Компоненты ссылаются на токены
через утилиты Tailwind (`bg-primary`, `text-muted-foreground`, `fill="var(--chart-1)"`).

Палитра (V35): бумага/чернила — hue 90 (тёплый белый) и hue 260 (нейтрально-чернильный);
фирменный штрих — petrol ~hue 210 (светлая тема: тонированные `--accent`/`--ring`,
тёмная: petrol как `--primary`/`--sidebar-primary`). Дефолтный фиолетовый shadcn (hue 285)
запрещён. `--chart-1..5` НЕ трогать в обоих блоках — семантика статусов и amber-закон.
Светлая и тёмная темы описаны в `:root` / `.dark`. Добавляя новый цвет (например, статус),
добавляй токен в ОБЕ темы, а в компоненте используй только его.

## Типографика

- Трио шрифтов (V35, то же, что на сайте `docs/index.html`): **Unbounded** (`--font-display`,
  subsets latin+cyrillic) — заголовки и бренд, **IBM Plex Sans** (`--font-plex-sans`,
  weights 400-700, cyrillic) — тело текста, **IBM Plex Mono** (`--font-plex-mono`,
  weights 400-600, cyrillic) — цифры, kbd, технические подписи.
  В `@theme inline`: `--font-sans: var(--font-plex-sans)`, `--font-heading: var(--font-display)`,
  `--font-mono: var(--font-plex-mono)`.
  НЕ называть переменную шрифта `--font-sans` в layout.tsx — цикл = serif-фолбэк
  (эта ошибка уже была). Geist Mono запрещён: у него нет кириллического подмножества —
  mono-текст на русском выпадал в системный фолбэк (дефект исправлен в V35).
- Заголовки h1-h4 получают `font-heading` + `letter-spacing: -0.02em` +
  `text-wrap: balance` автоматически из `@layer base` в globals.css. Параграфы —
  `text-wrap: pretty`. `CardTitle` — div, поэтому `font-heading` прописан в нём
  самом (card.tsx). Абзацы со шрифтом-брендом: `<span className="font-heading">`.
- Иерархия: h1 `text-3xl font-bold tracking-tight`, h2 `text-xl font-semibold`,
  подписи `text-sm text-muted-foreground`. Крупнее — только на лендинге (`text-4xl/5xl`).
- Деньги и числа в таблицах: `tabular-nums`. Клавиши/технические подписи: `font-mono`
  (IBM Plex Mono). Денежный формат — `formatMoney` из `@/lib/labels`.

## Макет и ритм

- Контейнер контента: `container mx-auto max-w-7xl p-6`. Вертикальные блоки — `space-y-6`,
  сетки карточек — `grid gap-4 md:grid-cols-2 lg:grid-cols-4`.
- Карточки: shadcn `Card` без изменений обводки; тени не наращивать — глубину даёт
  разница фонов (`bg-background` vs `bg-card`).
- Скругления через радиус-токены (`rounded-lg/xl`), не через произвольные значения.
- Иконки: `lucide-react`, размер `h-4 w-4` в строках, `h-5 w-5` в заголовках карточек.

## Сайдбар

Тёмный «чернильный» сайдбар в обеих темах (токены `--sidebar*`). Структура: бренд →
командная палитра (⌘K) → группы навигации с заголовками-надписями (`text-xs uppercase
tracking-wider text-sidebar-foreground/50`): «ОБЗОР» (Дашборд), «ПРОДАЖИ» (Воронка,
Сделки, Заявки, Счета), «КЛИЕНТЫ» (Контакты, Компании, Активности), «РАБОТА» (Задачи,
Доска задач, Календарь, Проекты), «СИСТЕМА» (Настройки). Активный пункт —
`bg-sidebar-primary text-sidebar-primary-foreground`, ховер — `bg-sidebar-accent`.
Внизу — пользователь (почта из `authClient.useSession()`) + переключатель темы + выход.

## Тёмная тема

next-themes подключён в `layout.tsx` (`attribute="class"`, `defaultTheme="system"`,
`enableSystem`), на `<html>` — `suppressHydrationWarning`. Переключатель — клиентский
компонент с `mounted`-проверкой (без неё — hydration mismatch). Тосты sonner —
`theme` из `useTheme`. Recharts-цвета — только `var(--chart-1..5)`, не hex.

## Статусы и бейджи

Семантика цвета фиксируется один раз в `@/lib/labels.ts` (или рядом с бейджами):
выиграно/успех — изумрудный, проигрыш/ошибка — красный (destructive), в работе —
фиолетовый (primary), ожидание — янтарный, нейтральное — secondary. Бейдж = мягкий
тонированный фон + текст того же тона (`bg-emerald-500/15 text-emerald-600 dark:text-emerald-400`),
не сплошная заливка. Пустые состояния: `text-sm text-muted-foreground` по центру,
одним предложением, без иконок-заглушек. Рендер — только через `<StatusBadge kind
status>` из `@/components/status-badge`, цвета/лейблы — только из `@/lib/labels.ts`
(`dealBadge`, `invoiceBadge`, `projectBadge`, `taskBadge`, `priorityToneClass`).
Дублировать маппинг в страницах запрещено.

## Принятые исключения (не «чинить», зафиксировано)

- hex в `pipeline.ts`-сидах, `business-presets.ts` (цвета этапов пресетов) и
  `settings/page.tsx` (`useState` цвета): данные пользователя,
  `<input type=color>` принимает только hex; рендер идёт через токен-фолбэк
  (`bg-muted-foreground` + условный `style`).
- WAIT-бейдж: текст `text-amber-800 dark:text-amber-300` поверх `bg-chart-4/20`
  (V35 a11y-фикс: amber-700 давал 4.31:1 на подложке — ниже 4.5, гейт ловил;
  `--chart-4` как ТЕКСТ запрещён — 2.26:1 на белом, теперь только подложка).
  Эталон подбора текста бейджа: ≥4.5:1 на своей подложке (SUCCESS emerald-700
  4.65, ERROR destructive 5.04, WORK primary 11.57).
- `text-[10px]`, `w-72`, `min-h-28`, `max-h-[85vh]/[360px]`: плотность kanban/календаря
  и диалогов, не типографика (заголовки групп — строго `text-xs`).
- CSV-экспорт: сырые числа без `formatMoney`, лейблы из `@/lib/labels.ts` (канон с ё:
  `Завершён`, `Отменён`).
- `Select items={{...}}` + явные `<SelectItem>` — штатный API Base UI
  (`SelectRoot.d.ts`: `items?: Record<string, ReactNode> | [...]`), доказан
  функционально: выбор «Выиграна» фильтрует список 3→1. Не удалять.
- Ошибки auth-форм: только `toast.error` (sonner глобален), нативный `alert()` запрещён.
- `--destructive` светлой темы затемнён до `oklch(0.5 0.205 29)` (контраст 5.06:1,
  a11y-требование для `text-xs`); тёмная тема без изменений.
- Счётчик активных фильтров (`<Badge>{activeCount}</Badge>` в FilterSheet) — сплошной
  `default`-вариант: это нотификационный бейдж-счётчик, а не статус; конвенция мессенджеров.
- Тап-таргеты (#168): содержательные ссылки и заголовки карточек на ≤768px — ≥44px
  (`max-md:py-3`/`max-md:min-h-11` в примитивах, не на страницах). Обвязка
  (`[data-slot="button"]`: «Доска» 93×32, «CSV» 63×32, иконки 28×28) остаётся 28–32px —
  это выше пола WCAG 2.5.8 (AA, 24×24); 44px здесь — рекомендация Apple HIG / AAA 2.5.5,
  а не требование. Замер — сам e2e-гейт на собранном дереве (`e2e/crm.spec.ts`): 0 элементов
  ниже 24px на 12 маршрутах. В e2e-гейте кнопки исключены селектором
  `:not([data-slot="button"])`; убери исключение — гейт покраснеет, подгонять порог
  высотой нельзя.
- Тап-отступ не на зажатом боксе (#168): `line-clamp` режет геометрию по padding-edge,
  поэтому `max-md:py-3` нельзя ставить на сам `-webkit-line-clamp`-элемент — следующая
  строка открывается ВНУТРИ его же высоты и ложится на соседа (заголовок сделки
  дорисовывался на бейдж «Открыта»; геометрия мерилась на собранном дереве 01.12.2026).
  Отступ живёт на обёртке: `RecordCardTitle` = wrapper `max-md:py-3` → зажатый span.
  Гейт: в e2e (`e2e/crm.spec.ts`, регресс #168) у зажатого бокса проверяется нулевой свой
  вертикальный отступ и высота ≤ clamp × line-height; в vitest (`record-card-title-source.test.tsx`)
  — скан литералов src на сочетание отступа и зажатия на одном узле.
- Фокус палитры двухчастный (#167/#171): Escape и подложка возвращают фокус на
  ОТКРЫВШИЙ элемент (`finalFocus` на `DialogContent`), а выбор пункта — на
  `main h1` новой страницы (без h1 — на `main`): скринридер объявляет «Счета»,
  Tab продолжается из содержимого. Гонку не проигрывать: диалог уезжает с
  анимацией ~200 мс и его `finalFocus` срабатывает ПОСЛЕ появления h1 — сфокусировать
  заголовок раньше демонтажа диалога значит отдать фокус назад (замер `171-green-palette.log`
  против красного `171-mut-M15-palette.log`). Base UI ставит на фон `inert`, но НЕ
  `aria-modal` — атрибут явный. `usePathname` в палитре не использовать: она вне
  Suspense, хук валит prerender (см. грабли Next.js 16).

## Данные и графы

- Графики recharts: сетка `strokeDasharray="3 3"` + `var(--border)`, оси `fontSize={12}`
  и `tick={{ fill: "var(--muted-foreground)" }}`, без вертикальных линий сетки там, где
  хватает горизонтальных. Кривые — `strokeWidth={2}`, скругление `radius` у Bar.
- ОБЯЗАТЕЛЬНО `isAnimationActive={false}` на `<Bar>` и `<Line>`: в recharts v3
  mount-анимация «зависает» от нулевых размеров, если rAF не тикает (фоновая вкладка) —
  бары/линии не отрисовываются вовсе (issue recharts#7377). Для дашборда мгновенный
  рендер и так правильнее. CSS-переменные в `fill`/`stroke` (`var(--chart-1)`) — валидны.
- Формат валюты: `125 000 ₽` (пробел-разделитель, символ после числа).

## Лендинг

Тёмный герой с радиальным фиолетовым свечением (`bg-[radial-gradient(...)]` поверх
`bg-background`), крупный заголовок `text-5xl font-bold tracking-tight`, одна строка
описания, три кнопки (primary / outline / ghost). Никаких каруселей и градиентных
баннеров из 2010-х.

## Грабли Next.js 16 (Cache Components) — проверено на этом проекте

1. `usePathname`/`useSearchParams` в клиентском компоненте вне `<Suspense>` = падение
   prerender-а. Паттерн: вынести хук в узкий клиентский компонент и обернуть в
   `<Suspense fallback={...идентичный по разметке...}>` — фолбэк без активного состояния,
   подсветка применяется после гидрации, сдвига нет.
2. `useRouter` — безопасен, Suspense не нужен.
3. Динамические маршруты `[id]` — серверная страница с `await params` + `Suspense`
   вокруг async-лоадера (см. `src/app/(dashboard)/deals/[id]/page.tsx`).
4. После правок UI всегда `npm run build` перед сдачей — prerender ловит то, что dev
   прощает. Фолбэки Suspense должны выглядеть как итоговый блок, а не «spinner в пустоте».

## Чек-лист перед сдачей UI-правок

- [ ] Нет хардкод-цветов вне токенов (grep `#[0-9a-f]{3,6}` в `src/` — только легаси-логотипы)
- [ ] Обе темы проверены скриншотом (переключатель в сайдбаре)
- [ ] `npm run build` зелёный
- [ ] Кириллица рендерится IBM Plex Sans'ом (не Times, не Inter — Inter запрещён)
- [ ] Пустые состояния и состояния загрузки выглядят аккуратно и в тон макету
- [ ] Все icon-only кнопки и поля без видимого лейбла имеют `aria-label` (grep `size="icon"` + ручной обход)

## Тестирование (обязательно перед сдачей)

Проект покрыт Vitest (1010 тестов, 94 файлааа: labels/formatMoney/formatDate/formatCompactMoney/cn + маппинги бейджей/приоритета + рендер StatusBadge + CSV-экспорт/инъекции/импорт (importCsvRows) + wiring кнопки ImportCsvButton: потолок размера, сброс file-input, занятое состояние, мегабайты в тосте из константы + связка deal↔invoice (счёт переживает удаление сделки: FK `Invoice_dealId_fkey` стоит в SET NULL, а фантомный dealId отвечает BAD_REQUEST без осиротевшей строки) + белый список ключей `.github/dependabot.yml` (под `groups` схема допускает только patterns/exclude-patterns/update-types/applies-to/dependency-type; красный check на этом файле молча выключает весь поток обновлений) + fail-closed секрет + NaN-guard + матрица прав permissionsFor + матрица прав на всех 74 процедурах appRouter (procedure-matrix: ANON→UNAUTHORIZED везде, кроме мастера первого запуска, VIEWER→FORBIDDEN на мутациях данных, 22 админ-процедуры поимённо, личные действия аккаунта — смена пароля и отзыв сессий — доступны VIEWER) + мастер первого запуска и роли (users.test.ts: первый ADMIN, отказ второму, ADMIN-only список/создание/смена роли, защита последнего ADMIN, смена/сброс пароля и отзыв сессий) + русские сообщения ошибок (zod-локаль, trpcToastMessage, ruAuthError) + money-арифметика (roundMoney/lineTotal/invoiceTotal + сверка с точным десятильным эталоном и с SQL-пересчётом из миграции) + валюты (CURRENCY_CODE/sumByCurrency + нормализация в роутерах) + генерация номера счёта (formatInvoiceNumber/parseInvoiceSequence/isUniqueViolation) + сводка дашборда analytics.getSummary + ротация бэкапов db-backup + схемы ввода validation.ts (юнит + интеграция через makeCaller) + кастомные поля (normalizeFieldValue/fieldOptions/formatCustomValue/customEntityTypeLabels + общий resolveFieldValues для DEAL/COMPANY/CONTACT через makeCaller + шаблоны бизнеса (V36: целостность определений + серверное применение — роли, идемпотентность, порядок, ноль фейка)) + роутер заявок verso (leads.getAll со связями, leads.setStatus: FORBIDDEN для VIEWER, русская валидация статуса, leads.create: ручная заявка и отказ пустой формы, leads.convert: одна транзакция «контакт + сделка на первом этапе + связи», дубль e-mail и второй клик → CONFLICT, отклонённая заявка не конвертируется) + контракт заголовка карточки (#180/#169: разметка RecordCardTitle + сканер всех CardTitle в дашборде) + Playwright E2E (10 файлов = 8 специй + 2 setup, 96 тестов: setup-логины админ+viewer, лендинг, 307-защита, неверный пароль→русский тост, security-заголовки + CSP-гидрация, OG-мета и robots.txt визитки (список disallow сверяется с диском гейтом robots-routes, а сервер отдаёт его целиком), счета, печать, read-only матрица VIEWER, состояния ошибок запросов, мобильное меню 360px, заголовок вкладки на каждый раздел и обход клавиатурой через переход к содержимому, подтверждения разрушительных действий (#166) и круг create→правка→удаление для компаний, контактов, проектов, активностей и задач (волна 1), подписи всех видимых select в живом DOM (#165), ⌘K-палитра: возврат фокуса, раскладка, live-объявления, aria-modal (#167; выбор пункта ведёт фокусом на заголовок новой страницы — #171), неделимый заголовок остаётся в своей карточке (#180/#169), на 390px содержательная ссылка не режется многоточием без title и не ниже 44px, а страница не уходит в горизонтальный скролл (#168), статус и этап различимы и адреса набраны mono (#169), заявки из verso видны на /leads, статус меняется с экрана и возвращается через tRPC (#179), конверсия заявки даёт контакт и сделку со живыми ссылками, повтор отказывает, круг самоочищается (волна 2), карточка записи равна значениям из базы по клику из списка и ждёт данные скелетом, календарь листается (волна 3), a11y-аудит axe-core ×22 (16 списков и гостевых + календарь и пять карточек записей), кастомные поля: полный круг поле→сделка→удаление с самоочисткой). Запуск: `npm test`, `npm run test:watch`, `npm run e2e` (нужен запущенный `npm run start` на :3000; демо: `npm run db:seed-demo` — админ + зритель, оба Test12345!), отдельный a11y-проект: `npx playwright test --project=a11y`. E2E включает print-медиа тест (при emulateMedia(print) aside скрыт), security-заголовки тест (X-Frame-Options/nosniff/Referrer-Policy/Permissions-Policy/CSP из next.config headers()) и CSP-детектор (нарушения CSP → ошибки консоли → тест падает). Конфиг: проекты `setup`/`setup-viewer` (по одному логину, storage → gitignored `e2e/.auth*.json`) + проекты `crm`/`fields`/`destructive`/`palette`/`naming`/`viewer`/`a11y`/`guard` с зависимостями, `retries: 1` как страховка; в CI webServer поднимает сервер сам (`CI=true`). Причина: дефолтный rate-limit better-auth — max 3 запроса к /sign-in* за 10 секунд (после перехода на 2 логина сьют идёт 86/86). Грабли: `testMatch` анкеровать `/…/auth\.setup\.ts$/` — без якоря `auth\.setup\.ts` совпадает и с `viewer-auth.setup.ts` (общий хвост), проекты задваивают логины и ловят 429.

- `tests/unit/` — чистая логика: `formatMoney`, `formatDate`, `cn` (tailwind-merge),
  `error-messages.test.ts` (русские тосты: zod-локаль + trpcToastMessage + ruAuthError).
- `e2e/crm.spec.ts` — Playwright: лендинг+авторство, 307-защита, вход, счета, печать.
- `e2e/guest-guard.spec.ts` — единственный спек без `storageState`: смотрит на приложение
  глазами гостя (приватные страницы → `/sign-in`, поддельный cookie не сессия, публичные
  файлы отдаются по content-type, а не редиректятся). Проекту `guard` намеренно не выставлен
  `storageState` — иначе проверка деградирует в «залогинившийся видит свой вход».
- `tests/server/` — интеграционные тесты tRPC-роутеров через `createCallerFactory`
  на ОТДЕЛЬНОЙ тестовой БД (`file:./test.db`, миграции в `tests/global-setup.ts`).
  Контекст собирается вручную в `makeCaller(role)`: "ADMIN" | "MANAGER" | "VIEWER" | "ANON".
- dev.db из тестов не трогается никогда; `test.db` в .gitignore.
- Правила: новый мутационный роутер = тест на создание + роли (VIEWER писать не может,
  delete — только ADMIN) + граничные значения; новый lib-модуль = unit-тест;
  новый маппинг статус→цвет/лейбл = unit-тест в `labels.test.ts` (без теста не сдавать);
  фикс видимой ошибки = e2e-регресс (как неверный пароль→тост, security-заголовки);
  фантом-зависимости запрещены: пакет `cn` удалён, `cn()` — только из `@/lib/utils`
  (после удаления возврат `from "cn"` роняет build — так и задумано).
- Матрица прав: сервер и UI-гейт обязаны совпадать. `delete` всех сущностей —
  `adminProcedure` (регресс V22: invoices.delete был authedProcedure → VIEWER мог
  удалять счета; починено + тест). UI-гейты — только через `usePermissions()`:
  `permissionsFor(role)` (чистая функция, тестируется) → `canWrite` (ADMIN+MANAGER),
  `canDelete` (ADMIN). Админ-only процедуры на сервере = гейт `canDelete` в UI
  (settings-этапы — adminProcedure, поэтому кнопки этапов скрыты от MANAGER).
- Паранойя: CSV-инъекции нейтрализуются префиксом `'` (CWE-1236, тест в `csv.test.ts`);
  секрет только из окружения — без `BETTER_AUTH_SECRET` процесс падает при импорте
  `@/lib/auth` в ЛЮБОЙ среде (дефолтного ключа нет, волна 5 §3; тесты в `auth-secret.test.ts`),
  `.env`/`dev.db`/`test.db`/`e2e/.auth*.json` в gitignore.
  Граница маршрутов живёт в одном чистом модуле `src/lib/route-guard.ts`
  (`decideGuard(pathname, hasSession)`, `src/proxy.ts` только вызывает его, сессия —
  проверка, а не наличие cookie): закрыто всё, чего нет в `PUBLIC_ROUTES`,
  `PUBLIC_METADATA_PATHS` и `PUBLIC_ASSET_PREFIXES`, поэтому новая страница внутри
  `(dashboard)` защищена по умолчанию, а новый файл в `public/` или новый метаданный
  маршрут в корне `src/app` обязаны быть добавлены туда явно — дрейф в обе стороны
  красит `tests/unit/route-guard.test.ts` (он читает диск) и `e2e/guest-guard.spec.ts`.
  Поток запросов ограничен фиксированными окнами на руках в обработчике
  (`src/lib/rate-limit.ts`, без новой зависимости): 30/мин на адрес для
  `/api/webhooks/verso`, 1200/мин для `/api/trpc/*`; число взято из замера
  `.evidence/corvid-w5/measure-trpc.json`, ключ — `x-forwarded-for`, то есть потолок на
  источник, а не аутентификация.
  Демо-доступ на чистой БД: `npm run db:seed-demo` — сеет ОБА аккаунта (test@corvid.dev
  ADMIN + viewer@corvid.dev VIEWER, оба Test12345!) ПРЯМО В БД через `better-auth/crypto`
  (формат salt:hash сверен логином 200), идемпотентно, без запущенного сервера —
  работает и в CI (sign-up API не умеет пересаживать пароль существующему аккаунту).
  Глобальные границы: `app/error.tsx` (краш сегмента → брендированная карточка с retry),
  `app/global-error.tsx` (краш root-layout, свой <html>), `app/not-found.tsx` (404),
  `app/(dashboard)/error.tsx` (одна граница на всю авторизованную зону: раздел берётся из
  карты `src/lib/nav.ts` по `usePathname()`, а не угадывается; волна 3). Детальные `[id]`
  ждут данные скелетом `DetailSkeleton` — три границы (loading.tsx, Suspense в page.tsx,
  isPending-ветка карточки) с одной подписью, текст «Загрузка…» вместо скелета запрещён
  гейтом `tests/unit/route-boundaries.test.ts`.
  SQLite-надёжность: `prisma.ts` выставляет `journal_mode=WAL` (персистентно, один раз)
  + `timeout: 5000` (busy_timeout) в адаптере. a11y: e2e-проект `a11y` (axe-core 4,
  WCAG 2 A/AA, гейт serious+critical = 0: лендинг, вход, 404, дашборд, счета, доска
  задач, воронка, заявки, настройки, календарь и пять карточек записей — deal/contact/
  company/project/invoice, id берутся из списка) — 96 e2e всего: 1 auth.setup + 1 setup-viewer + 38 crm +
  1 fields + 9 destructive + 3 naming + 7 palette + 8 viewer + 22 a11y + 6 guard.
- Нюансы: vitest exclude e2e/** (иначе подберёт Playwright-спеки); Next 16 не типчекает tests/ (исключены из tsconfig — их проверяет Vitest);
  аудит зависимостей (`npm audit`, Dependabot) закрыт по факту, а не игнорированием:
  транзитивный minimatch принудительно ^11.0.10 через `overrides` для eslint,
  @eslint/config-array, @typescript-eslint/typescript-estree, @ts-morph/common,
  parse5, vite и mysql2 подняты там же до исправленных версий
  (копия 3.1.5 под eslint-config-next вне уязвимого диапазона и не трогается),
  shadcn-CLI — в devDependencies, поэтому deepmerge 4.3.1 (CVE-2026-93753, патча нет)
  живёт только в dev-графе; алерт закрыт как tolerable risk с причиной.
  vitest 5.1.0 ПРИНЯТ (интеграция с Dependabot-мёржами remote, ребейз V22-V26 поверх):
  tinypool и @vitest/mocker исчезли из дерева целиком — 2 critical устранены без
  overrides; текущий `npm audit` = 0 (22.12.2026), `--omit=dev` = 0. 18.11.2026
  picomatch ReDoS (CVE-2026-112366 / GHSA-fc5q-39xc-vjpf) накрыл всю glob-цепочку
  (21 high), но в тот же день совет ОТОЗВАН как «not a security issue»;
  19.11.2026 `npm audit` и `--omit=dev` = 0 уязвимостей без изменения зависимостей.
  Урок: перед «tolerable risk» сверять статус advisory (Withdrawn) и не откатывать
  vitest через `npm audit fix --force` ради уже снятого алерта.
  Смена пути импорта
  сгенерённого клиента Prisma: `@/generated/prisma/client` (было `@/generated/prisma`) —
  затрагивает prisma.ts, trpc.ts и всё, что импортирует типы/клиент; regen = `npx prisma generate`.
  SQLite не любит параллельные записи → `fileParallelism: false` в vitest.config.ts;
  WAL в prisma.ts убирает взаимоблокировку читателей/писателя на файле БД;
  `Date.now()` в клиентских компонентах запрещён при prerender — паттерн
  `useState(null) + useEffect` с eslint-комментарием; mount-флаг — `useSyncExternalStore`.
- CSP (V23, формулировка исправлена #178): nonce-вариант НЕсовместим со статикой/PPR (доки
  Next — все страницы стали бы динамическими), принят documented fallback: CSP в next.config
  (строка `CSP_HEADER`, e2e сверяет живой заголовок с ней равенством) + `'unsafe-inline'` в
  `script-src` — inline-скрипты гидрации Next остаются inline (замер 02.12.2026 по HTML:
  16 на /dashboard, 19 на /), React экранирует вывод, `dangerouslySetInnerHTML` в src нет.
  Experimental `sri` ставит `integrity=sha256` НЕ на все чанки: 6 из 22 тега `<script src>`
  на /dashboard, 6 из 15 на /, 0 из 1 у стилей — чанки идут с того же origin, что уже
  разрешён `script-src 'self'`, так что SRI усиливает цепочку поставки, а не ограничивает
  выполнение. `style-src 'self' 'unsafe-inline'`
  — recharts/sonner ставят style-атрибуты. Dev-режим добавляет `'unsafe-eval'` (React dev).
- БД: FK-индексы на всех foreign-key колонках (миграция `add_fk_indexes`, 16 CREATE INDEX);
  Session/Account userId — для better-auth. Новые FK-поля = индекс в схеме.
- Денежная арифметика (V26 «Целостность»): ТОЛЬКО через `@/lib/money` —
  `roundMoney` (копейки), `lineTotal` (qty×price строки), `invoiceTotal`
  (итого = сумма приведённых строк; инвариант печати: Итого == сумме строк).
  Флоат-артефакты (0.1×3=0.30000000000000004) не должны попадать в сводки/CSV —
  дублировать `items.reduce(...)` в страницах запрещено.
- Номер счёта (V26, правка 07.12.2026): порядок выдаёт постоянная строка
  `InvoiceSequence (id = 1)` — `invoices.create` в одной транзакции поднимает пол
  `MAX(существующих INV-[0-9]+)` (нужен только для строк, вставленных мимо
  счётчика: демо, прямые правки БД, миграция), затем `increment: 1`. Прежний
  «максимум + 1» после удаления последнего счёта read-ил уменьшившийся максимум и
  повторно выдавал уже существовавший в документах номер; `count + 1` ломался на
  UNIQUE ещё раньше. Строка `INV-9223372036854775807` и выше — SQLite насыщает
  CAST, поэтому create падает в BAD_REQUEST «Диапазон номеров счетов исчерпан»,
  а не выдаёт младший (возможно занятый) номер. Гейты —
  «восемь параллельных create дают восемь подряд идущих номеров»,
  «удалённый номер не выдаётся заново, серия идёт вперёд» и
  «номер, вставленный мимо счётчика, не перекрывается» в
  `tests/server/invoices.test.ts`; цена агрегата против `findMany` замерена в
  `tests/server/scale-measure.ts`.
- Счёт как документ: `DRAFT → SENT/PAID/CANCELLED`, `SENT → PAID/CANCELLED`;
  PAID и CANCELLED терминальны, повтор того же статуса идемпотентен (не двигает
  `paidAt`/`issuedAt`/`updatedAt`). На выпуске (`DRAFT → SENT|PAID`) пишутся
  `issuedAt` и снимки клиента (`clientNameSnapshot`/`clientEmailSnapshot`/
  `clientAddressSnapshot`): переименование компании не переписывает уже отданный
  счёт, деталь и список читают снимок, живые связи — только у черновика.
  Удаляется только черновик; номер после удаления не возвращается.
- Ресурсы (V27): (1) виджеты дашборда НЕ тянут getAll ради count/суммы —  аналитические запросы (`analytics.getSummary`: count + aggregate._sum + Promise.all,
  никаких include); новые виджеты — так же. (2) tRPC `provider.tsx`:
  `defaultOptions.queries.staleTime = 30_000` (фокус окна не перезапрашивает свежие
  данные; мутации инвалидируют кэш явно — invalidate() refetch'ит независимо от
  staleTime, поэтому потоки «создал → перешёл в список» не ломаются). (3) `npm run
  db:backup` (`scripts/db-backup.mjs`): online backup API (читает сквозь wal) →
  `journal_mode=DELETE` на копии → quick_check + сверка состава со снапшотом той же
  read-транзакции → атомарный hard link без перезаписи (`-002` при коллизии секунды) → ротация
  BACKUP_KEEP (10, ≥1). Прежняя форма `wal_checkpoint(TRUNCATE)` + `copyFileSync` теряла
  закоммиченные строки под живым читателем и завершалась нулём (07.12.2026: 3 строки →
  1 в копии, quick_check ok); наивное копирование живой WAL-базы теряет транзакции из
  -wal файла. `npm run db:restore` проверяет копию, резервирует цель до перезаписи и
  снимает её сайдкары: осиротевший `-wal` от ранее удалённой цели SQLite домешивает в
  восстановленную базу строки, которых в копии нет (красный прогон мутации без чистки).
- Миграции/CI (V28): (1) drift guard `npm run db:check` = `prisma migrate diff
  --from-migrations … --to-schema … --exit-code` (0 чисто, 2 дрейф; без него правка
  schema.prisma без миграции проходила CI молча — deploy применял старые миграции,
  падение откладывалось до первого запроса к новой колонке). (2) порядок в ci.yml:
  build СТРОГО до e2e — webServer стартует `npm run start`, а без .next он падает
  («Could not find a production build», провал V27 CI); бэкап-регресс локальной
  гигиены не отменён. (3) concurrency ci-${{ github.ref }} cancel-in-progress +
  timeout-minutes: 30. PowerShell-грабля: Set-Content -Encoding UTF8 пишет BOM →
  P1012 у prisma diff; временные схемы-копии писать через node fs (без BOM).
- Валюты (V29): коды — ровно 3 латинские буквы в верхнем регистре. Вход tRPC —
  `currencySchema` (`src/server/currency.ts`: regex + uppercase transform;
  раньше z.string() принимал любую строку в БД). Сводки НЕ смешивают валюты:
  `sumByCurrency` (`src/lib/currency.ts`) группирует, приводит к копейкам,
  сортирует по убыванию суммы; `getSummary` отдаёт `valueByCurrency` через
  prisma groupBy (лёгкость V27 сохранена); карточки счетов рендерят по строке
  на валюту. `formatMoney(total, currency)` — всегда со своей валютой.
- Визитка (V30, пересобрана в V30.1 по вердикту пользователя «AI-слоп»):
  НОЛЬ ФЕЙКА — ни одной выдуманной сущности. ЗАПРЕЩЕНО: нарисованные
  «мок-канбаны» с придуманными компаниями/сделками (даже собранные из
  настоящих примитивов), бенто-сетка фич с иконками, радиальные свечения
  (hero-glow удалён и с лендинга, и с sign-in, CSS-класс удалён), чипы
  с пульсирующими точками, карусели, фейковые цитаты/логотипы/цифры.
  ПРАВИЛЬНО (паттерн Linear): липкая nav (blur + border/60) с брендом,
  якорями, GitHub и «Войти»; герой — h1 text-5xl + одна строка сути +
  2 CTA (Войти/GitHub) + mono-строка стека; под ним НАСТОЯЩИЙ интерфейс —
  скриншоты приложения в `public/screenshots` (воронка/счёт/дашборд,
  сняты с демо-данных, dsf=2 2880px, next/image `unoptimized` + реальные
  width/height против CLS; пересъёмка: `node scripts/screenshots.mjs`
  при поднятой `npm run start`); далее strip цифр (1010 Vitest · 96
  Playwright · 0 serious a11y · 0 high/critical — синхронизировать
  с README) и 2 чередующихся строки «скриншот + фактический текст»,
  блок «Инженерия» списком без карточек/иконок, финальный CTA, плотный
  подвал. (1) Метаданные в layout.tsx: metadataBase из
  `NEXT_PUBLIC_SITE_URL ?? localhost:3000`, title template, OG/Twitter
  (twitter:image падает на opengraph-image автоматически), robots.ts закрывает
  приватную зону (Disallow: /dashboard… /sign-in, /api) — регресс e2e «OG-мета
  и robots.txt отдаются». (2) OG-карточка `opengraph-image.tsx` (next/og,
  satori, статический рендер на билде): satori НЕ видит globals.css/CSS-переменные
  → inline-литералы = точные копии токенов тёмной темы (задокументированное
  hex-исключение, значения получены oklch→hex конвертацией); fontkit в next/og
  не читает woff2 (и EOT!) — только TTF: CSS API Google Fonts отдаёт TTF по
  легаси-UA (Android 2.2; IE UA даёт EOT, современный — woff2), шрифт vendored
  `public/fonts/manrope-latin-800.ttf` + OFL-Manrope.txt; дефолтный шрифт
  satori без жирных начертаний — «Corvid» выходит тонким. Текст OG — латиницей.
  (3) Scroll-driven reveal (`.reveal-up`, `animation-timeline: view()`): ТОЛЬКО
  transform, без opacity — axe-core снимает цвета в момент до скролла, и
  полупрозрачный бленд (opacity из кейфрейма) фейково ловится как
  color-contrast serious (поймано a11y-гейтом V30); браузеры без поддержки
  видят контент сразу, обёрнуто в prefers-reduced-motion. (4) `BrandMark alt`:
  внутри ссылки-бренда логотип декоративен (`alt=""` в `Brand`), иначе имя
  ссылки дублируется («Corvid Corvid»). (5) Hero-анимация входа —
  `motion-safe:animate-in slide-in-from-bottom-3` из уже установленной
  tw-animate-css; `fade-in`/opacity ЗАПРЕЩЁН (V35: axe снимает цвет посреди
  анимации, бленд даёт ложный color-contrast serious — 4.03 на лендинге);
  новых анимационных зависимостей НЕ добавлять (аудит не должен расти).
  (6) E2E-замки визитки: h1 содержит «Corvid» и строка
  «© 2026 ssrjkk · Corvid CRM» в подвале — не переименовать.
- Пресеты бизнеса (V36 «Любой бизнес»): один клик в Настройках превращает
  установку в рабочий процесс отрасли. (1) определения — ТОЛЬКО чистый
  `src/lib/business-presets.ts` (id/name/tagline/stages/fields), его импортируют
  и клиент для превью, и сервер для записи; (2) сервер `presets.applyPreset`
  (adminProcedure) работает в транзакции и АДДИТИВНО: этапы пропускаются по
  имени, поля — по `[entityType,label]`, новые продолжают максимальный `order`,
  ничего не переименовывается/не удаляется; повторное применение = 0 created
  (идемпотентность); (3) НОЛЬ ФЕЙКА: создаются только определения, ни одной
  выдуманной сделки/компании/контакта; (4) UI-гейт `canDelete` совпадает с
  adminProcedure, превью показывает этапы и поля выбранного шаблона, кнопка
  заблокирована без выбора; (5) ГРАБЛЯ tRPC: ключ роутера `apply` запрещён
  (`Reserved words used in router({}) call`) — процедура называется
  `applyPreset`; (6) тесты: `tests/unit/business-presets.test.ts` (уникальные
  id/имена/лейблы, hex, SELECT-варианты) + `tests/server/presets.test.ts`
  (ADMIN-only, идемпотентность, сохранение существующих, порядок, 0 фейка).
  Новый пресет = запись в массиве + прогон этих тестов; схемные миграции не
  нужны, таблицы переиспользуются (PipelineStage/CustomField).
- Первый запуск воронки (V37 «Без сюрпризов»): `pipeline/page.tsx` НЕ вызывает
  `initDefault` автоматически на монтировании (раньше MANAGER/VIEWER получали
  FORBIDDEN-тост при каждом заходе, а выбранный шаблон потом дублировал этапы).
  Пустая воронка показывает карточку «Этапы ещё не заданы»: админу — кнопки
  «Выбрать шаблон» (ведёт в Настройки) и «Создать базовые этапы» (initDefault,
  тосты успеха/ошибки), остальным — «Попросите администратора…» без мёртвых
  кнопок. Гейт — `canDelete` (совпадает с adminProcedure).
- Ожидаемые ошибки ≠ INTERNAL (V38): бизнес-ошибки бросаются `TRPCError` с
  кодом — BAD_REQUEST (значение кастомного поля, неизвестный fieldId, пустой
  SELECT), CONFLICT (дубликат названия поля/этапа, этап со сделками),
  NOT_FOUND (устаревшая вкладка: поле/этап уже удалён). Plain Error оставляем
  только для неожиданных сбоев: errorFormatter превращает его в общий
  «Внутренняя ошибка сервера» и прячет причину в лог. Тесты проверяют и код,
  и что `trpcToastMessage` отдаёт русский текст как есть.
- Ввод tRPC (V31): ЕДИНСТВЕННЫЙ источник схем ввода — `src/server/validation.ts`
  (`LIMITS`, `moneySchema`, `titleSchema` = `requiredText("название")`,
  `requiredText(label, max?)`, `optionalText/optionalNullableText`,
  `emailSchema/phoneSchema/shortTextSchema/websiteSchema/addressSchema`,
  `tagsSchema/optionalNullableTagsSchema`, `dateStringSchema` и optional(Nullable)-
  варианты, `hexColorSchema`, `invoiceItem(s)Schema`). Все 14 роутеров
  (activities/analytics/audit/companies/contacts/customFields/deals/invoices/leads/onboarding/pipeline/projects/tasks/users)
  обязаны брать схемы оттуда, не сочинять локальные `z.string().min(1)`. Список
  сверяется с диском гейтом `tests/unit/docs-counters.test.ts`, а не с памятью автора.
  Сообщения —
  по-русски (их показывает errorFormatter). Правки лимитов — только в LIMITS.
  Нюанс zod v4: `.trim()` превращает схему в ZodPipe — тип выходного значения
  уже пост-тримовый. Забытый экспорт из validation.ts проявляется как
  `TypeError: ... reading 'optional'` при ЗАГРУЗКЕ роутера + ложные TS-ошибки
  Prisma-типов ниже по течению — сначала чинить экспорт. users.ts (создание сотрудников и смена роли) и onboarding.ts (мастер первого запуска) не исключение: их схемы тоже в validation.ts.
- Кастомные поля (V32 «Универсальность»): вариативность под любой бизнес —
  админ заводит свои свойства сделки в Настройках (типы TEXT/NUMBER/DATE/SELECT
  с вариантами). Закон: (1) модели `CustomField` (`@@unique([entityType,label])`,
  `options` Json для SELECT) + `DealFieldValue` (FK-каскад С ОБЕИХ сторон —
  значения гибнут с полем и со сделкой, сирот нет по построению; test.db-чистка
  в `resetDb` до deal.deleteMany); (2) нормализация значения ТОЛЬКО в
  `src/server/custom-fields.ts` `normalizeFieldValue` (запятая и пробелы в
  числах — ru-ввод; DATE хранится как ввёл пользователь, без UTC-сдвига;
  SELECT — точный вариант; пустая строка = не заполнено), отображение —
  `src/lib/custom-fields.ts` (`formatCustomValue`/`fieldOptions`/
  `customFieldTypeLabels`), дублировать в страницах запрещено; (3) тип поля
  ПОСЛЕ создания не меняется (смена молча ломала бы сохранённые значения);
  (4) сужение вариантов SELECT в той же транзакции удаляет выпавшие значения;
  (5) deals.create/update принимают `fields` — полная замена (форма шлёт ВСЕ
  заполненные; `fields: []` = очистить; undefined = не трогать — CSV-импорт),
  валидация через `resolveFieldValues` ДО записи, транзакция откатывает сделку
  целиком («полусделки» нет); (6) getAll (definitions) читают все — формы
  обязаны уметь показать поля; правки — adminProcedure, гейт UI `canDelete`.
  Расширение на COMPANY/CONTACT (V33): таблицы `CompanyFieldValue`/
  `ContactFieldValue` — тот же FK-каскад с обеих сторон; `resolveFieldValues(
  entityType, raw)` переехал в `src/server/custom-fields.ts` и общий для трёх
  сущностей; роутеры companies/contacts принимают `fields` с той же семантикой
  полной замены; в Настройках — переключатель сущностей (Сделки/Компании/
  Контакты), метки — `customEntityTypeLabels` в либе.
- Сайт-визитка `docs/index.html` (GitHub Pages) — V34 «Айдентика». Закон:
  (1) концепция «ворон на бумаге»: бумага `#F6F4EE`, чернила `#23252B`,
  отлив оперения `#2E6E7E` (petrol), штрих-клюв `#B45309` (amber); БЕЗ
  градиентов, маскотов, GSAP/CDN — ноль JavaScript на странице; (2) шрифты
  self-hosted в `docs/fonts/*.woff2` + `fonts.css` (unicode-range, swap):
  Unbounded 600 — заголовки, IBM Plex Sans 400/600 — текст, IBM Plex Mono
  400/500 — цифры/код; Inter/Manrope/Geist Mono в сайте запрещены (слоп);
  (3) герой = три утверждения о механике («Своя воронка. Свои поля. Свои
  счета.») + НАСТОЯЩИЙ скриншот из `docs/screenshots/` (копия
  `public/screenshots/`, пересъёмка `node scripts/screenshots.mjs` при
  поднятом `npm run start`, потом снова Copy-Item в docs); (4) цифры
  «1010 Vitest / 96 Playwright / 0 serious a11y / 0 high/critical» синхронизировать с README и `src/app/page.tsx` stats;
  (5) команды запуска в блоке «Запуск» — только существующие скрипты
  package.json (db:seed-demo отдельной командой, «учебная сделка после
  первого запуска» — ложь, запрещена); og:image на несуществующий файл
  не ссылаться; тест переименования: если копия переживает замену бренда
  без потери смысла — это слоп, переписывать про механику.
- Айдентика приложения = айдентика сайта (V35): layout.tsx подключает то же трио
  через next/font (self-hosted на билде, CSP `connect-src 'self'` остаётся честным):
  Unbounded `--font-display`, IBM Plex Sans `--font-plex-sans`, IBM Plex Mono
  `--font-plex-mono` — ВСЕ с cyrillic-подмножеством. Палитра `:root`/`.dark`
  в globals.css = зеркала site-палитры: бумага `oklch(0.977 0.006 90)` /
  чернила `oklch(0.245 0.015 260)`, sidebar тёмно-чернильный в обеих темах;
  тёмная тема — petrol как primary/ring, sidebar `oklch(0.14 0.012 260)`.
  OG-карточка (`opengraph-image.tsx`) — inline-hex КОПИИ тёмных токенов
  (#0D0E12/#6FB2BC/#F2F1EA/#9C9EA9 — hex-исключение, satori не видит CSS),
  шрифт вордмарка — vendored TTF `public/fonts/unbounded-latin-600.ttf`
  (легаси-UA трюк, OFL рядом); Manrope TTF оставлен для истории, OG больше
  его не использует. icon.svg и corvid-logo.svg — плоский силуэт ворона
  (бумага #F6F4EE, чернила #23252B, единственный цветовой штрих — клюв
  #B45309); градиентные маскоты с румянцами запрещены. Число e2e = 96
  (разбор по десяти проектам — выше, в абзаце «96 e2e всего»): регресс кастомных полей
  `e2e/custom-fields.spec.ts` — самоочистка try/finally, dev.db без сирот,
  проект `fields` в playwright.config (anchored testMatch, одна сессия setup).
- E2E-данные (V28, вторая пробоина): e2e в CI гоняется против ПУСТОЙ ci.db —
  раньше сьют молча полагался на данные локального dev.db (INV-0001, этапы):
  «печать счёта» падала кликом по несуществующему INV-0001, CSP-тест — отсутствием
  recharts-svg (воронка без этапов = «Нет данных»). Фикс: `db:seed-demo` сеет
  не только аккаунты, но и демо-ДАННЫЕ (5 этапов initDefault-цветами, сделка,
  INV-0001 с 2 позициями, две заявки для /leads), идемпотентно — только в пустые
  таблицы. Кроме a11y-анкера «Пётр Галкин»: он вставляется по имени, потому что
  держит детерминизм скана — кнопка «В сделку» рендерится только у NEW/QUALIFIED,
  и без вечной строки аудит мерил бы /leads наугад (дефект WCAG 2.5.3 жил ровно
  там; поэтому скан `/leads` в `e2e/a11y.spec.ts` ищет конвертируемую карточку по
  имени). Доступное имя такой кнопки собирается из
  содержимого + `sr-only`-контекста, а не из `aria-label`.
  Проверка
  пайплайна локально = симуляция CI: DATABASE_URL=file:./ci.db → migrate deploy
  → db:seed-demo ×2 (второй прогон = обновления, дублей нет) → сервер с этим env
  → e2e 96/96.
- Русские тосты (V25 «последняя миля»): ВСЁ, что пользователь читает в ошибках,
  на русском —
  (1) `src/server/zod-ru.ts` включает локаль zod v4 (`z.config(ru())` из
  `zod/v4/locales/ru.js`, side-effect импорт в trpc.ts; расширение .js обязательно —
  exports zod маппит субпуть без расширения и node-ESM не добавляет его сам);
  (2) `src/server/error-format.ts` `trpcToastMessage()` + errorFormatter в trpc.ts:
  БЕЗ него тост валидации показывал сырой JSON — в zod v4 `ZodError.message`
  это JSON.stringify(issues), а tRPC v11 кидает TRPCError без message и берёт
  cause.message; INTERNAL → общий русский текст, причина уходит в лог сервера;
  (3) `src/lib/auth-errors.ts` `ruAuthError()` — map кодов better-auth (их дефолтные
  message английские: «Invalid email or password»); rate-limit better-auth отдаёт
  429 БЕЗ code — маппится по статусу; неизвестный код → общий русский текст,
  оригинал пишется в консоль вызывающим кодом. Регресс: e2e проверяет русский
  текст тоста («Неверная почта или пароль») — до V25 тест закреплял английский.
- `shadcn` в devDependencies (перенос V25): это CLI-генератор компонентов,
  в рантайме не импортируется; в dependencies тянул deepmerge/ts-morph/minimatch
  в prod-аудит. `prisma` остаётся в dependencies — нужен для migrate deploy
  при деплое.

## Чек-лист «все виды проверок» перед сдачей работы

- [ ] `npm test` — все тесты зелёные (unit + server/роли)
- [ ] `npm run lint` — 0 ошибок
- [ ] `npx tsc --noEmit` — 0 ошибок типов (tsconfig не включает tests/ — их валидирует Vitest)
- [ ] `npm audit` — 0 high/critical (и `--omit=dev` = 0), dev-low допустим только с записанной причиной; бывший picomatch-high отозван 18.11.2026 как не-security issue; новых high быть не должно
- [ ] `npm run build` — production-сборка проходит (prerender ловит client-хуки)
- [ ] `npm run e2e` на свежем `npm run start` (старые серверы → chunk-mismatch)
- [ ] E2E-смоук в браузере: дашборд, воронка, счета открываются, шрифты/тема на месте
- [ ] Обе темы + кириллица визуально
