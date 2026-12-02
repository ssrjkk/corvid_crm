# Волна 4 — журнал гейтов и мутаций (хвост)

Дата: 02.12.2026. Ветка: `chore/wave4-doc-counters` поверх `origin/main` `3790c15`.
Код волны 4 (лимиты, серверные фильтры, серверная CSV, хранёный итог счёта) ушёл в
`main` в PR #21 — там же таблица мутаций M35–M37, доказанных на том дереве. Этот
файл закрывает хвост: гейты, которых в PR #21 не было, плюс повторение M38 уже
на этом дереве, потому что к моменту PR #21 она была только заявлена.

Правило то же: новый гейт считается существующим, только если он краснел на
намеренной порче артефакта. Каждый лог ниже — вывод команды, а не пересказ;
полные расшифровки лежат здесь же в каталоге (`.txt`, потому что `*.log` в
`.gitignore:32`).

## Что добавлено и что этим удерживается

| Гейт | Что держит | Мутация | Лог |
| --- | --- | --- | --- |
| `tests/server/paged-lists.test.ts` | ни один `getAll` не отдаёт таблицу целиком, `total` = тот же `where` | M35 (PR #21) | — |
| `tests/server/list-filters.test.ts` | серверный `where` равен прежнему клиентскому, кастомные поля в CSV, экранирование формул | M36, M37 (PR #21) | — |
| `tests/server/invoice-overdue-parity.test.ts` | сводка счётов сходится с подсветкой строки, деньги считаются по таблице | M38a/b/c | `m38a-lte-cutoff.txt`, `m38b-count-no-status.txt`, `m38c-groupby-one-status.txt` |
| `tests/server/invoices.test.ts` → «сохранённый итог = суммы позиций» | колонка `total` правда заполняется, а не пересобирается на экране | M39 | `m39-total-zero.txt` |
| `tests/server/seed-demo-idempotency.test.ts` | сид не плодит строки и не врёт про итог счёта | M40a, M40b | `m40a-seed-total-zero.txt`, `m40b-seed-deal-guard.txt` |
| `tests/server/scale-measure.ts` (вне `npm test`) | 10 000 сделок остаются страницей, выгрузка — 4 запроса | анти-вакуум внутри теста | `scale-measure.txt`, `scale-measure-2.txt`, разбор в `SCALE.md` |
| `tests/unit/docs-counters.test.ts` | витрина, README, SKILL, docs и PROMPT называют одно число | строка getAll в PROMPT | `npm-test.txt` |

## M38 — сводка счётов (перепроверено на этом дереве)

Команда прогона для всех трёх: `npx vitest run tests/server/invoice-overdue-parity.test.ts`.

**M38a** — в `src/server/routers/invoices.ts` `dueDate: { lt: cutoff }` → `{ lte: cutoff }`
(срок «сегодня» становится долгом ровно в 00:00 своих же суток):

```
× счётчик сводки совпадает с предикатом подсветки строки
× срок сегодня — ещё не долг, завтра — тем более
× оплаченный и черновик не попадают в долг
AssertionError: expected 3 to be 2   (трижды)
Tests  3 failed | 6 passed (9)
```

**M38b** — убрать фильтр статуса из `count` (`where: { status: SENT, dueDate: … }` →
`where: { dueDate: … }`, то есть «PAID и черновик тоже долг»):

```
AssertionError: expected 4 to be 2
AssertionError: expected 4 to be less than 4
Tests  3 failed | 6 passed (9)
```

**M38c** — оставить в `groupBy` только `SENT`, «Получено» теряет агрегат:

```
× выставлено и получено — полные суммы в своих валютах
AssertionError: expected {} to deeply equal { RUB: 80000 }
Tests  1 failed | 8 passed (9)
```

Попутно замер отклонил четвёртую идею: обрезать сам `groupBy` страницей через `take`
нельзя — адаптер SQLite отваливается ошибкой клиента (`node_modules/@prisma/client/src/runtime/getPrismaClient.ts:1012`),
а не расхождением суммы. Такой «красный» ничего не доказывает, поэтому в гейт он не
занесён (в шапке файла это написано отдельной строкой).

Восстановление: `src/server/routers/invoices.ts` после каждой мутации возвращён
байт-в-байт — `sha1sum` `f19ee420c3305388897228f9e438d995fe441aa8`, `git diff` по файлу пуст.

## M39 — хранёный итог счёта

Дефект класса «тест проходит при `total = 0`»: `tests/server/invoices.test.ts` уже
содержал «позиции сохраняются с суммой qty × price», но он пересчитывал итог из
`items` локально и никогда не смотрел в колонку. Список, деталь и печать показывают
именно колонку.

Мутация — `total: invoiceTotal(input.items)` → `total: 0` в `invoices.create`:

```
✓ позиции сохраняются с суммой qty × price      ← старый тест зелёный при битой колонке
× колонка total заполнена при создании
× список, деталь и сумма строк называют одно число
AssertionError: expected +0 to be 60000
AssertionError: expected +0 to be 2469.17
Tests  2 failed | 8 passed (10)
```

То, что старый тест остался зелёным, — и есть смысл новых двух проверок.
Восстановление: тот же sha1, `git diff` пуст.

## M40 — сид `scripts/seed-demo.mjs`

Гейт проверяет три вещи на отдельной `seed-demo-drift.db`: точные счётчики десяти
таблиц после первого запуска, ноль новых строк после второго, и равенство
`Invoice.total` сумме позиций.

**M40a** — `total` в прямом `INSERT INTO Invoice` → `0` (это и был реальный дефект,
найденный волной 4: витрина показывала «0 ₽» при двух позициях на 60 000):

```
× итог каждого счёта равен сумме его позиций
AssertionError: итог в таблице ≠ сумма строк: [{"number":"INV-0001","stored":0,"sum":60000}]
Tests  1 failed | 2 passed (3)
```

**M40b** — ослабить guard на сделку (`dealCount === 0` → `dealCount >= 0`), то есть
вернуть неидемпотентность:

```
× второй запуск не добавляет ни одной строки
-   "Deal": 1,
+   "Deal": 2,
Tests  1 failed | 2 passed (3)
```

Восстановление: `scripts/seed-demo.mjs` → `sha1sum` `7a24584064303317600ee3c5a4e275bc771c791e`,
`diff` с эталонной копией пуст.

## Числа финального дерева (эти же — в README, SKILL, docs, витрине)

| Команда | Результат | Лог |
| --- | --- | --- |
| `npm test` | `Test Files 58 passed (58)` / `Tests 502 passed (502)`, `Duration 141.22s (import 85%, tests 11%, environment 3%)` | `npm-test.txt` |
| `npx vitest run` на дереве коммита | `58 passed (58)` / `502 passed (502)`, `Duration 128.52s (import 85%, tests 11%, environment 3%, transform 1%)` — тот же сьют, разница только в секундах машины | `npm-test-final.txt` |
| `node scripts/check-test-count.mjs .evidence/corvid-w4/npm-test.txt` | `README = прогон (58 файлов / 502 тестов)` | — |
| `npx tsc --noEmit` | exit 0 | — |
| `npm run lint` | `0 ошибок`, 8 предупреждений (все легаси, `eslint` без `--max-warnings`) | — |
| `npm run build` (CI env) | exit 0, prerender без ошибок | — |
| `npx playwright test` (CI env, `CI=true`) | `71 passed (1.4m)`, 0 flaky | `playwright.txt` |
| `npx playwright test --project=a11y` | `16 passed (29.7s)` | `playwright-a11y.txt` |

Числа сдвинулись дважды. Сначала документы вровали расходиться с диском: гейт
краснел на «README: 53 файла, на диске: 58», «SKILL: 53 vitest-файлов, на диске: 58»
и «README.ru.md: «56 процедур» ≠ 62» (прогон того момента — `Tests 3 failed | 497 passed (500)`).
Потом в `tests/server/invoices.test.ts` добавились два теста сохранённого итога —
итог стал 502, и это число одним дифом прошло по всем поверхностям, которые называет
гейт: `README.ru.md:83,85`, `.agents/skills/corvid-design/SKILL.md:175,296,407`,
`docs/index.html:7,170,238`, `src/app/page.tsx:17`. Отдельно гейт краснел на
зачёркивании строки про `getAll` в `PROMPT.md` («в PROMPT.md нет строки «N процедур
getAll(…»), — эту строку гейт читает как живой счётчик, и зачёркивание выключило бы
проверку; исправлено на формулировке, которая остаётся детектируемой.

## Что осталось незакрытым после волны 4

- План запросов (`EXPLAIN`) на 10 000 строк не замерялся: подтверждены только
  количество обращений к базе и конечность страницы.
- `a11y` покрывает 15 целей `page.goto`, не каждую страницу приложения.
- `isolate: false` даёт 5,5× выигрыша и красит два теста на `process.env.TZ` —
  оставлено как есть по Разделу «`isolate: false`» в `SCALE.md`.
