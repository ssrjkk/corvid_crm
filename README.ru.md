<div align="center">

![Corvid CRM](public/corvid-logo.svg)

# Corvid CRM

> **Языки:** [English](README.md) · [Русский](README.ru.md)

**CRM для фриланса, которую не стыдно открыть при заказчике: сделки, счета, клиенты, задачи и аналитика — в одном месте.**

</div>

---

Тёплая «бумажная» база + чернильный текст и один petrol-акцент (отлив воронова пера), типографика Unbounded + IBM Plex Sans/Mono с кириллицей, светлая и тёмная темы из oklch-токенов. Сдержанность уровня Linear — ноль каруселей и градиентных баннеров.

**Сайт:** https://ssrjkk.github.io/corvid_crm/

## Скриншоты

Сняты с опубликованного сайта в настоящем браузере (Chrome, 1440×900 и 390×844).

| Главная | Разделы |
| --- | --- |
| <img src="docs/screenshots/home.jpg" width="420" alt="Corvid CRM — главная страница"> | <img src="docs/screenshots/content.jpg" width="420" alt="Corvid CRM — разделы сайта"> |

<p align="center"><img src="docs/screenshots/mobile.jpg" width="320" alt="Corvid CRM — мобильная версия"></p>

Интерфейс приложения, который собирается из этого репозитория:

<img src="docs/screenshots/dashboard.png" width="420" alt="Corvid CRM — dashboard"> <img src="docs/screenshots/pipeline.png" width="420" alt="Corvid CRM — pipeline"> <img src="docs/screenshots/invoice.png" width="420" alt="Corvid CRM — invoice">

## Что умеет

| Модуль | Коротко |
|---|---|
|  **Дашборд** | воронка продаж, выручка по месяцам, задачи на сегодня и просрочки |
|  **Воронка** | Kanban с drag-and-drop; перенос в «Выиграна»/«Проиграна» закрывает сделку |
|  **Сделки** | карточки: задачи, активности, теги (через запятую), CSV-экспорт, фильтры |
|  **Счета** | позиции работ, автонумерация `INV-0001…`, статусы, просрочки, печать/PDF |
|  **Клиенты** | контакты и компании, CSV-импорт и экспорт |
|  **Задачи** | список + Kanban-доска по статусам, приоритеты, дедлайны |
|  **Календарь** | задачи и дедлайны проектов по месяцам |
|  **Проекты** | привязка к сделке 1:1 (уровень БД), статусы |
|  **Активности** | звонки, письма, встречи, заметки — по сделкам, контактам, компаниям |
|  **Настройки** | шаблоны бизнеса (этапы + поля в один клик), этапы воронки, кастомные поля |
|  **Заявки из Verso** | `POST /api/webhooks/verso`: HMAC-подпись по точному телу, идемпотентность по `sourceEventId` (уникальный индекс, гонка → `duplicate`, а не 500), заявки читаются на `/leads` со сменой статуса, Telegram-алерт голым fetch без разметки; активность с исходом уведомления пишется только при сбое доставки (SKIPPED/FAILED), при успехе — никакой записи |
|  **⌘K** | командная палитра: навигация + глобальный поиск по сделкам, контактам, счетам |
|  **Темы** | светлая и тёмная из oklch-токенов, переключатель в сайдбаре |
|  **Роли** | ADMIN / MANAGER / VIEWER — зритель только читает (проверено матрицей тестов) |

## Быстрый старт

```bash
git clone https://github.com/ssrjkk/corvid_crm.git
cd corvid_crm
npm install

# .env — пример:
#   DATABASE_URL="file:./dev.db"
#   BETTER_AUTH_SECRET="сгенерируй: npx auth secret"
#   BETTER_AUTH_URL="http://localhost:3000"

npx prisma migrate dev
npm run dev          # → http://localhost:3000 (в другом терминале:)
npm run db:seed-demo # демо-аккаунты (test@corvid.dev / viewer@corvid.dev, оба Test12345!) + демо-данные: этапы воронки, сделка, счёт INV-0001, две заявки для /leads — демо и a11y-анкер (идемпотентно: блоки в пустые таблицы, анкер сверяется по имени)
```

Регистрация — это бутстрап установки, а не постоянная дверь: пока в базе нет ни
одного пользователя, `/sign-up` открыт и первый аккаунт получает роль ADMIN
(default `role` в `prisma/schema.prisma`). С появлением первого пользователя
регистрация закрывается: API отвечает `403` с кодом `SIGN_UP_CLOSED`, а форма
показывает русский тост «Регистрация закрыта: владелец в системе уже есть».
Причина: corvid однопользовательский — ни одна tRPC-процедура не фильтрует
данные по автору, поэтому второй аккаунт видел бы все сделки, счета и контакты
первого. Дальнейшие аккаунты заводятся только на стороне базы
(`npm run db:seed-demo` пишет строки напрямую через Prisma).
Для e2e нужен собранный `.next`: под `CI=true` Playwright сам поднимает прод-сервер
(`npm run start -- -p $E2E_PORT`, `reuseExistingServer: false` в `playwright.config.ts`),
без CI — ожидается уже запущенный `npm run start`. Демо-аккаунты: `npm run db:seed-demo`
сеет ОБА аккаунта идемпотентно (админ test@corvid.dev и зритель viewer@corvid.dev) — оба `Test12345!`.

## Качество: 502 vitest + 71 e2e, всё зелёное

- **Vitest:** 58 файлов / 502 теста
- **tRPC:** 13 роутеров / 62 процедур
- **Playwright:** 9 файлов (7 специй + 2 setup) / 71 тест

Строки выше — под гейтом `tests/unit/docs-counters.test.ts` (он же сверяет
счётчики и список e2e-проектов в `.agents/skills/corvid-design/SKILL.md`, числа прав
из раздела «Безопасность» — с массивами `tests/server/procedure-matrix.test.ts`,
лимиты — 256 KiB, 5 МБ, «тест шлёт 1 МБ», `BACKUP_KEEP`, `≥32 символов` для
`BETTER_AUTH_SECRET` и rate-limit better-auth — с константами кода и `dist` пакета,
порог «Node 20.9+» — с `engines` установленного next, a11y-числа отдельного прогона —
с живым `playwright test --list`, мажоры стека — с `package.json`, порядок гейтов
конвейера — с `.github/workflows/ci.yml`, а список роутеров, обязанных брать схемы
ввода из `validation.ts`, — обходом `src/server/routers`; все перечисленные
поверхности — README,
дизайн-скилл, `docs/index.html` и лендинг — проверяются одними и теми же детекторами:
названное число обязано равняться замеру; у `PROMPT.md` свои правила: движущиеся
счётчики тестов оттуда убраны, а два структурных числа — сколько процедур `getAll`
и на скольких страницах живёт a11y-проект — сверяются с живым `appRouter` и целями
`e2e/a11y.spec.ts`. Роутеры и процедуры берутся из живого `appRouter._def`,
файлы — обходом `tests/` и `e2e/`. То, что нельзя измерить без собранного
приложения — покрытие чанков `integrity=sha256` и число inline-скриптов гидрации,
обосновывающее `'unsafe-inline'`, — сверяет с живым прогоном той же сборки
`e2e/crm.spec.ts`. Число тестов статически не считается (часть кейсов генерируется
циклами) и сверяется со строкой итога свежего прогона.

```bash
npm test        # Vitest: вся чистая логика + все 13 tRPC-роутеров на изолированной test.db, матрица ролей и матрица прав на всех процедурах appRouter, русские тосты, money-арифметика, гонка номеров счетов, сводка дашборда, ротация бэкапов, мультивалютные сводки, схемы ввода (V31), кастомные поля сделок (V32) и компаний/контактов (V33: общий resolver, FK-каскад, полная замена), шаблоны бизнеса (V36: роли, идемпотентность, порядок, ноль фейковых сущностей), приём заявок из verso (подпись, replay/будущий ts, чужой секрет, тело больше 256 KiB (тест шлёт 1 МБ), глубокий JSON, ×10 дублей и гонка, SQL-инъекция, XSS как данные, исходник без HTML-sink), роутер заявок leads.getAll/setStatus/create/convert (чтение со связями, ручная заявка, конвертация в контакт и сделку одной транзакцией, дубль e-mail и повторный клик → CONFLICT, FORBIDDEN для VIEWER), подписи полей и имена icon-only кнопок по всем .tsx)
npm run lint    # ESLint: 0 ошибок, 0 варнингов
npx tsc --noEmit # TypeScript: 0 ошибок
npm audit       # 0 high/critical (этот же гейт стоит в CI)
npm run build   # Next.js 16 production-сборка: prerender ловит то, что dev прощает
npm run e2e     # Playwright (71, включая 15 тестов a11y-проекта): setup-логины (админ + VIEWER), лендинг, OG-мета и robots.txt, 307-защита, неверный пароль→тост, security-заголовки и CSP, счета, печать, кастомные поля (полный круг), read-only матрица VIEWER, состояния ошибок запросов, мобильное меню (360px), подтверждения разрушительных действий и полный круг create→правка→удаление для компаний, контактов, проектов, активностей и задач, подписи всех видимых select в живом DOM, ⌘K-палитра (возврат фокуса на открывший элемент, Ctrl+K на русской раскладке, live-объявление числа результатов и правдивый текст при сбое данных), неделимый заголовок карточки остаётся в своей колонке (#180/#169), на 390px содержательная ссылка не режется многоточием без title и не ниже 44px, а страница не уходит в горизонтальный скролл (#168), статус и этап на карточке различимы, а адреса набраны моноширинным (#169), заявки из verso видны на /leads и статус меняется с экрана (#179), конверсия заявки из UI даёт контакт и сделку со живыми ссылками, повторная конвертация отказывает, а круг самоочищается (волна 2), карточка записи = значения из базы по клику из списка, а не «страница открылась»: компания→контакт→сделка→проект→счёт с проверкой суммы и таблицы позиций, пока данные не приехали — скелет карточки без заголовка и ссылок (волна 3), календарь листается и ведёт на сделку (волна 3)
npx playwright test --project=a11y  # те же 15 a11y-тестов + 1 setup-логин = 16 тестов отдельным прогоном: axe-core, WCAG 2 A/AA, serious/critical = 0 на лендинге, входе, 404, дашборде, счетах, доске задач, воронке, заявках, настройках, календаре и в пяти карточках записей (сделка, контакт, компания, проект, счёт)
```

- CI гоняет ВСЁ: audit (`high/critical = 0`) → drift guard (`npm run db:check` — схема обязана соответствовать миграциям, иначе красный) → test → сверка счётчика (`node scripts/check-test-count.mjs vitest.log` — число тестов в README обязано совпадать со строкой итога прогона; неразобранный лог = exit 2, а не зелёный) → typegen → tsc → lint → **build ДО e2e** (webServer в e2e стартует собранный `.next`) → полный e2e (Playwright сам поднимает сервер через webServer, `CI=true`); новый пуш отменяет устаревший прогон ветки.
- Один логин на роль в e2e (setup-проекты + shared storage): дефолтный rate-limit better-auth — max 3 запроса к `/sign-in*` за 10 секунд.
- CSV-инъекции нейтрализуются (`'`-префикс, CWE-1236), импорт ограничен 5 МБ.
- Без `BETTER_AUTH_SECRET` production-сборка падает сразу (fail-closed), а не раздаёт forgeable-сессии.
- Удаление любых сущностей — только ADMIN: `tests/server/procedure-matrix.test.ts` обходит
  все 62 процедур живого `appRouter._def` и требует `FORBIDDEN` для MANAGER на каждой
  из 9 delete-процедур (`activities/companies/contacts/customFields/deals/invoices/projects/tasks.delete`
  + `pipeline.deleteStage`) и на всём 17-процедурном админ-контуре; `tests/server/access.test.ts`
  держит то же на уровне поведения (создание/редактирование доступны MANAGER).
  Security-заголовки (X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy) проверяются e2e-тестом.

## Данные и бэкапы

SQLite живёт в WAL-режиме (`journal_mode=WAL` — быстрые записи, читатели не блокируют писателя).
Следствие: наивное копирование `dev.db` при работающем приложении теряет последние транзакции —
они лежат в `dev.db-wal`, а не в основном файле.

```bash
npm run db:backup    # снапшот в backups/corvid-YYYYMMDD-HHmmss.db
```

Скрипт делает безопасно:

1. `PRAGMA wal_checkpoint(TRUNCATE)` — сливает wal в основной файл и обрезает его;
2. копирует файл в `backups/`;
3. **доказывает целостность копии** (`PRAGMA quick_check` на копии; битая копия удаляется, скрипт падает);
4. ротация: хранит `BACKUP_KEEP` (по умолчанию 10) свежих бэкапов, старые удаляет.

Восстановление: остановить сервер → заменить `dev.db` файлом из `backups/` → запустить.
`backups/` в git не попадает.

## Стек

Next.js 16 (App Router, Cache Components, Partial Prerender) · React 19 · TypeScript 5 · Tailwind CSS v4 (oklch-токены) · tRPC v11 + TanStack Query · Prisma 7 + SQLite · Better Auth (email/пароль + роли) · recharts · dnd-kit · next-themes · Vitest + Playwright.

Дизайн-система проекта живёт в [`.agents/skills/corvid-design/SKILL.md`](.agents/skills/corvid-design/SKILL.md) — токены, типографика, грабли Next 16 и чек-листы подхватываются агентами автоматически.

## Безопасность

- **Роли**: ADMIN / MANAGER / VIEWER; мутации — только MANAGER+ADMIN, удаление любой сущности — только ADMIN (серверные `adminProcedure` + UI-гейты `usePermissions`). Граница снимается с живого `appRouter._def`: `tests/server/procedure-matrix.test.ts` перебирает все 62 процедур и требует `UNAUTHORIZED` без сессии, `FORBIDDEN` для VIEWER на каждой мутации и `FORBIDDEN` для MANAGER на всех 17 админ-процедурах (9 delete-процедур — `activities/companies/contacts/customFields/deals/invoices/projects/tasks.delete` + `pipeline.deleteStage`, плюс `customFields.create/update/reorder`, `pipeline.createStage/updateStage/reorderStages/initDefault`, `presets.applyPreset`); список зафиксирован поимённо, поэтому понижение процедуры в правах ломает тест. Под ролью VIEWER то же проверено e2e.
- **Заголовки** (e2e сверяет живой `Content-Security-Policy` с строкой `CSP_HEADER` из `next.config` равенством, а не подстрокой): `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests`. `'unsafe-inline'` в `script-src` — сознательный fallback, а не забывчивость: nonce-режим требует динамического рендера всех страниц и несовместим с Cache Components/PPR (проект статический + partial prerender), а inline-скрипты гидрации в HTML есть — замер 02.12.2026: 16 на `/dashboard` и 19 на `/`, и оба числа под той же e2e-проверкой сборки; `unsafe-eval` в production-заголовке нет, это отдельная проверка теста. Experimental `sri` ставит `integrity=sha256` не на все чанки: измерено 6 из 22 тега `<script src>` на `/dashboard` и 6 из 15 на `/`, у таблиц стилей — 0 из 1; эти же пары чисел e2e сверяет с живым замером этой же сборки — сдвинулась сборка, красным станет тест, а не документация; все чанки приходят с того же origin, который уже разрешён `script-src 'self'`, поэтому SRI здесь — усиление цепочки поставки, а не граница выполнения. Равно проверяются `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera/microphone/geolocation выключены).
- **Секрет**: без `BETTER_AUTH_SECRET` в production процесс падает при старте (fail-closed), поддельные сессии невозможны.
- **CSV**: инъекции формул (`= + - @ Tab CR`, CWE-1236) нейтрализуются префиксом `'`; импорт ограничен 5 МБ.
- **Русский интерфейс ошибок**: локаль zod (русская), читаемое сообщение вместо JSON от tRPC, маппинг кодов better-auth — сырые английские тексты до пользователя не доходят (проверено e2e).
- **Аудит зависимостей**: 0 уязвимостей — и `npm audit`, и `npm audit --omit=dev` (проверено 01.12.2026 — оба по 0). Прежний high по picomatch (CVE-2026-112366) оказался ложным: 18.11.2026 совет отозван как «not a security issue», алерт снят реестром без изменения зависимостей. Откат vitest через `npm audit fix --force` не нужен и запрещён.

## Деплой

Подходит для Vercel/собственного сервера. Для продакшена с доступом с нескольких устройств переведи БД на PostgreSQL (`prisma/schema.prisma` → `provider = "postgresql"`, миграции те же). Локальный SQLite удобен для личного использования на одном ПК.

Обязательные переменные окружения: `DATABASE_URL`, `BETTER_AUTH_SECRET` (≥32 символов, `npx auth secret`), `BETTER_AUTH_URL` — точный адрес, по которому открывается приложение: better-auth отбивает запросы с чужим `Origin` (403 INVALID_ORIGIN).

Порядок выкладки: `npm run db:backup` → `npx prisma migrate deploy` → `npm run build` → старт сервера. Миграции применяются до старта, бэкап — до миграций (sqlite-файл возвращается на место при откате). Схема без миграции не пройдёт и CI: `npm run db:check` (exit 2 = дрейф).

## Лицензия

[MIT](LICENSE) © 2026 [Sergey Sitnikov (ssrjkk)](https://github.com/ssrjkk)
