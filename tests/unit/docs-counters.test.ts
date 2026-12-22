import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { appRouter } from "@/server/routers/_app";
import { CSP_HEADER, SRI_ALGORITHM } from "../../next.config";

/**
 * Числовые утверждения README и дизайн-скилла обязаны совпадать с кодом и
 * деревом — тот же класс
 * дефекта, что в verso закрыт гейтом docs-vs-code. До этого гейта README.ru.md
 * утверждал «Vitest: 200 тестов» при измеренных 332 и два разных числа роутеров
 * в одном файле — «ВСЕ 13 tRPC-роутеров» в комментарии к `npm test` и «на всех 11
 * роутерах» в разделе про права, — при двенадцати примонтированных в appRouter.
 *
 * Источник правды — не строка, переписанная автором теста: роутеры и процедуры
 * берутся из живого `appRouter._def`, файлы — обходом `tests/` и `e2e/`. Итоговое
 * число тестов статически не выводится: часть кейсов заводится циклами по часовым
 * поясам (tests/unit/date-filter.test.ts, date-semantics.test.ts,
 * revenue-months.test.ts), поэтому литералов `it(` в исходниках меньше, чем
 * тестов в прогоне. Этот номер сверяется со строкой итога свежего прогона — вне
 * набора, чтобы гейт не сравнивал README сам с собой.
 */

const ROOT = process.cwd();
const READMES = ["README.ru.md", "README.md"];
// Дизайн-скилл — тоже числовое утверждение о дереве, и его читает агент перед
// правкой UI, а не только человек.
const SKILL_DOC = ".agents/skills/corvid-design/SKILL.md";

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function walk(absDir: string, re: RegExp, acc: string[] = []): string[] {
  for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
    const full = path.join(absDir, ent.name);
    if (ent.isDirectory()) walk(full, re, acc);
    else if (re.test(ent.name)) acc.push(full);
  }
  return acc;
}

type RouterShape = {
  _def: { record: Record<string, unknown>; procedures: Record<string, unknown> };
};
const shape = appRouter as unknown as RouterShape;
// Мерж-дерево tRPC, а не список импортов в `_app.ts`: роутер, который импортирован,
// но не примонтирован, в `_def.record` не появляется — и рассказ про него врёт.
const ROUTERS = Object.keys(shape._def.record).sort();
const PROCEDURES = Object.keys(shape._def.procedures);

const vitestFiles = walk(path.join(ROOT, "tests"), /\.test\.tsx?$/).length;
const specFiles = walk(path.join(ROOT, "e2e"), /\.spec\.ts$/).length;
const setupFiles = walk(path.join(ROOT, "e2e"), /\.setup\.ts$/).length;
//playwright-файлов в сборе = сценарии + setup (auth, viewer-auth)
const pwFiles = specFiles + setupFiles;

// Пункты markdown-списка целиком: перенесённая строка продолжает предыдущий
// пункт, поэтому проверка «в утверждении есть цифра» обязана видеть весь пункт,
// иначе перенос слова «чанках» на новую строку выключил бы проверку.
function bulletBlocks(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*[-*]\s+\S/.test(line)) out.push(line.trim());
    else if (out.length > 0 && line.trim() !== "") out[out.length - 1] += " " + line.trim();
  }
  return out;
}

type RouterClaim = { count: number; text: string };

// Единственный детектор: одно и то же выражение сверяет README и проверяет
// самопроверка ниже. Дублирование регулярки оставило бы дыру — самопроверка
// могла бы ловить дефект, которого реальный обход не видит.
function routerClaims(source: string): RouterClaim[] {
  return [...source.matchAll(/(\d+)\s+(?:tRPC-)?роутер[а-яё]*/gi)].map((m) => ({
    count: Number(m[1]),
    text: m[0].trim(),
  }));
}

describe("числа качества в README взяты из кода и дерева", () => {
  it("appRouter действительно содержит то, что заявлено", () => {
    // Анти-вакуум: при пустой инроспекции сравнение ниже стало бы «0 == 0», и
    // гейт молча выключился бы, продолжая печатать зелёный результат.
    expect(ROUTERS.length).toBeGreaterThanOrEqual(10);
    expect(PROCEDURES.length).toBeGreaterThan(ROUTERS.length);
    expect(ROUTERS).toContain("deals");
    expect(ROUTERS).not.toContain("_app");
  });

  it("структурированные строки README совпадают с замером", () => {
    const ru = read("README.ru.md");
    const vitest = ru.match(/\*\*Vitest:\*\*\s*(\d+)\s*файл[а-яё]*\s*\/\s*(\d+)\s*тест[а-яё]*/i);
    const trpc = ru.match(/\*\*tRPC:\*\*\s*(\d+)\s*роутер[а-яё]*\s*\/\s*(\d+)\s*процедур[а-яё]*/i);
    // `спе[а-яё]*`, а не `спека…`: в README слово стоит в форме «специ», и
    // фиксация именительного падежа молча убила бы проверку всей строки.
    const pw = ru.match(
      /\*\*Playwright:\*\*\s*(\d+)\s*файл[а-яё]*[^()]*\(\s*(\d+)\s*спе[а-яё]*[^)]*\)/i,
    );
    expect(vitest, "нет строки «**Vitest:** N файл / M тест»").toBeTruthy();
    expect(trpc, "нет строки «**tRPC:** N роутеров / M процедур»").toBeTruthy();
    expect(pw, "нет строки «**Playwright:** N файлов (M специй + K setup)»").toBeTruthy();
    expect(Number(vitest![1]), `README: ${vitest![1]} файлов, на диске: ${vitestFiles}`).toBe(vitestFiles);
    expect(Number(trpc![1]), `README: ${trpc![1]} роутеров, в appRouter: ${ROUTERS.length}`).toBe(ROUTERS.length);
    expect(Number(trpc![2]), `README: ${trpc![2]} процедур, в appRouter: ${PROCEDURES.length}`).toBe(PROCEDURES.length);
    const pwFilesClaim = Number(pw![1]);
    expect(pwFilesClaim, `README: ${pw![1]} playwright-файлов, на диске: ${pwFiles}`).toBe(pwFiles);
    expect(Number(pw![2]), `README: ${pw![2]} специй, на диске: ${specFiles}`).toBe(specFiles);
  });

  it("счётчики и список e2e-проектов в дизайн-скилле совпадают с деревом", () => {
    // SKILL.md — то, что читает агент перед правкой UI; его цифры дрейфуют
    // быстрее README. Замер 2026-12-01: файл утверждал «23 e2e всего: 2 setup +
    // 10 crm + 1 fields + 4 viewer + 6 a11y» и пять проектов, в то время как в
    // playwright.config их девять, а в прогоне 47 тестов.
    const doc = read(SKILL_DOC);
    // Срез существительного — «тест[а-яё]*» и «файл[а-яё]*», а не фиксированное
    // «файлов»: падеж меняется с последней цифрой (53 файла, но 50 файлов), и жёсткая
    // форма роняла бы детектор молча — ровно тот класс, из-за которого SKILL жил с
    // «23 e2e» при девяти проектах в конфиге.
    const vitest = doc.match(/Vitest \(\d+ тест[а-яё]*, (\d+) файл[а-яё]*/);
    const pw = doc.match(/Playwright E2E \((\d+) файл[а-яё]* = (\d+) специй \+ (\d+) setup/);
    expect(vitest, "нет фразы «Vitest (N тестов, M файлов» в SKILL.md").toBeTruthy();
    expect(pw, "нет фразы «Playwright E2E (N файлов = M специй + K setup» в SKILL.md").toBeTruthy();
    expect(Number(vitest![1]), `SKILL: ${vitest![1]} vitest-файлов, на диске: ${vitestFiles}`).toBe(
      vitestFiles,
    );
    expect(Number(pw![1]), `SKILL: ${pw![1]} playwright-файлов, на диске: ${pwFiles}`).toBe(pwFiles);
    expect(Number(pw![2]), `SKILL: ${pw![2]} специй, на диске: ${specFiles}`).toBe(specFiles);
    expect(Number(pw![3]), `SKILL: ${pw![3]} setup-файлов, на диске: ${setupFiles}`).toBe(setupFiles);

    const cfgProjects = [
      ...read("playwright.config.ts").matchAll(/name:\s*"([a-z0-9-]+)"/g),
    ].map((m) => m[1]);
    // Анти-вакуум: парсер конфига обязан видеть проекты, иначе сравнение ниже
    // превратилось бы в «пустое ⊆ пустого» и молча починило бы любой дрейф.
    expect(
      cfgProjects.length,
      "e2e-проекты не распарсились из playwright.config.ts",
    ).toBeGreaterThanOrEqual(7);
    const claimed = new Set<string>();
    for (const run of doc.matchAll(/проекты\s+((?:`[a-z0-9-]+`[\/\s]*)+)/g)) {
      for (const name of run[1].matchAll(/`([a-z0-9-]+)`/g)) claimed.add(name[1]);
    }
    expect(claimed.size, "в SKILL.md не названо ни одного e2e-проекта").toBeGreaterThan(0);
    expect([...claimed].filter((c) => !cfgProjects.includes(c)), "SKILL называет проект, которого нет в конфиге").toEqual([]);
    expect(cfgProjects.filter((c) => !claimed.has(c)), "SKILL молчит о проекте из конфига").toEqual([]);
    // Числа тестов по проектам («18 crm + 7 palette + 8 a11y») и итоги сверяются
    // со свежим прогоном вне набора: a11y-тесты заводятся циклом по маршрутам,
    // литералы `test(` в исходнике их не пересчитывают.
  });

  it("ни одно число перед словом «роутер» не расходится с appRouter", () => {
    const claims: string[] = [];
    for (const file of READMES) {
      for (const claim of routerClaims(read(file))) {
        if (claim.count !== ROUTERS.length) claims.push(`${file}: «${claim.text}»`);
      }
    }
    expect(claims).toEqual([]);
  });

  it("обе витрины цитируют CSP из next.config целиком", () => {
    // Класс #178: README описывал CSP словами «script-src self», тогда как сервер
    // отдаёт `script-src 'self' 'unsafe-inline'`, а e2e сверял только default-src —
    // то есть утверждение не проверялось ничем.
    const directives = CSP_HEADER.split(";").map((d) => d.trim());
    // Анти-вакуум: при пустой или схлопнутой строке сравнивать было бы не с чем.
    expect(directives.length, `CSP распалась на ${directives.length} директив`).toBeGreaterThanOrEqual(10);
    expect(directives.every((d) => d.length > 3), "в CSP есть пустая директива").toBe(true);
    // `upgrade-insecure-requests` значения не имеет, поэтому «каждая директива с
    // пробелом» было бы неверной проверкой; хватает непустоты и нижней границы числа.
    expect(directives.filter((d) => d.includes(" ")).length).toBeGreaterThanOrEqual(8);

    const bad: string[] = [];
    for (const file of READMES) {
      const text = read(file);
      const flat = text.replace(/\s+/g, " ");
      // Сверяется вся политика целиком, а не одна директива: мутация, убравшая
      // 'unsafe-inline' из конфига, оставляла бы «script-src 'self'» подстрокой уже
      // написанного README, и гейт был бы зелёным при ослабленной политике. Отрицательный
      // lookahead после политики не даёт README добавить директиву, которой в конфиге нет.
      // Парные backtick-фрагменты для этого не годятся: ``` в блоках кода сдвигают разбивку.
      const policy = CSP_HEADER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (!new RegExp(`${policy}(?!;)`).test(flat)) {
        bad.push(`${file}: CSP в README не равна политике из next.config (нет полной цитаты или лишняя директива)`);
      }
      // «script-src self» без кавычек — та самая ложная формулировка.
      if (/script-src(?!s)\s+[^'"]/u.test(flat)) bad.push(`${file}: script-src назван директивой без кавычек`);
      for (const block of bulletBlocks(text)) {
        if (!/\bsri\b/i.test(block)) continue;
        // Пункт про SRI обязан называть измеренное покрытие (цифра) и алгоритм из
        // конфига: «SRI-хеши на чанках» без цифры — формулировка, из-за которой #178
        // и появился. Литерал сравнивается со значением next.config, а не с памятью автора.
        if (!/\d/.test(block)) bad.push(`${file}: SRI без замера покрытия — «${block.slice(0, 70)}…»`);
        if (!block.includes(SRI_ALGORITHM)) bad.push(`${file}: SRI без алгоритма «${SRI_ALGORITHM}» из next.config`);
      }
    }
    expect(bad, "README описывает CSP иначе, чем её отдаёт сервер").toEqual([]);
  });

  it("детектор ловит расхождение (самопроверка гейта)", () => {
    // Ровно одно число верно, два других off-by-one в обе стороны. Литералы
    // («11» и «13» при 12 роутерах) превращали самопроверку в четвёртый
    // свидетель мутации: NC53 поднимает appRouter до 13, «13» становится
    // правдой, и тест падает по причине, не связанной с проверяемым дефектом.
    const wrong = routerClaims(
      `на всех ${ROUTERS.length} роутерах, затем ${ROUTERS.length + 1} роутерах и ВСЕ ${ROUTERS.length - 1} tRPC-роутеров`,
    );
    expect(wrong.map((c) => c.count)).toEqual([ROUTERS.length, ROUTERS.length + 1, ROUTERS.length - 1]);
    expect(wrong.filter((c) => c.count !== ROUTERS.length).map((c) => c.count)).toEqual([
      ROUTERS.length + 1,
      ROUTERS.length - 1,
    ]);
  });
});

/**
 * Витрина. `src/app/page.tsx` и `docs/index.html` — это то, что читает покупатель
 * до установки, и они месяцами публиковали «200 автотестов и 23 e2e» при замеренных
 * 366 и 47: предыдущие проверки читали только README, а PROMPT.md §3 требовал сверки
 * этих файлов вручную. Класс дефекта тот же, что с роутерами — число живёт в двух
 * местах и синхронизируется словами «синхронизировать при изменении».
 */

// Теги снимаются, переводы строк сворачиваются: `<b>200</b><span>тестов Vitest`,
// `value: "200", label: "тестов Vitest"` и перенесённая на новую строку разбивка
// «18 crm +\n 1 fields» должны читаться одним и тем же способом, иначе для каждого
// файла пришлось бы писать свой парсер.
function normalize(rel: string): string {
  return read(rel)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");
}

type Claim = { file: string; count: number; text: string };

function claimsFrom(file: string, source: string, patterns: RegExp[]): Claim[] {
  const out: Claim[] = [];
  for (const re of patterns) {
    for (const m of source.matchAll(re)) {
      out.push({ file, count: Number(m[1]), text: m[0].trim().slice(0, 60) });
    }
  }
  return out;
}

/**
 * `{ value: "200", label: "тестов Vitest" }` — число и слово разнесены кавычками и
 * `label:`, ни одна «число рядом со словом» регулярка их не склеит без риска
 * поймать мусор. Поэтому для массива статистики — отдельный парсер пар.
 */
function labelledClaims(file: string, source: string, metric: RegExp): Claim[] {
  const out: Claim[] = [];
  for (const m of source.matchAll(/"(\d+)",\s*label:\s*"([^"]+)"/g)) {
    if (metric.test(m[2])) out.push({ file, count: Number(m[1]), text: `${m[1]} ${m[2]}` });
  }
  return out;
}

const VITEST_PATTERNS = [
  // «366 vitest + 47 e2e» (README), «366 Vitest · 47 Playwright» (SKILL).
  /(\d+)\s*vitest(?!\s*[\d.])/gi,
  // «Vitest (366 тестов, 46 файлов» — SKILL.md. Срез «тест*», не «тестов»:
  // числительное меняется с последней цифрой («388 тестов», но «391 тест»).
  /Vitest\s*\(\s*(\d+)\s*тест[а-яё]*/gi,
  // «**Vitest:** 46 файла / 366 тестов» — README.
  /\*\*Vitest:\*\*\s*\d+\s*файл[а-яё]*\s*\/\s*(\d+)\s*тест[а-яё]*/gi,
  // «200 автотестов», «366 тестов Vitest» — лендинг и docs/index.html.
  /(\d+)\s*(?:автотест\w*|тестов\s+Vitest)/gi,
];

const E2E_PATTERNS = [
  // «47 e2e», «47 e2e всего: …», «23 e2e держат цифры честными».
  /(\d+)\s*e2e\b/gi,
  // «Число e2e = 23» — форма «после слова», которую первый шаблон не видит.
  /e2e\s*=\s*(\d+)/gi,
  // «→ e2e 20/20» — итог прогона в форме дроби.
  /e2e\s+(\d+)\/\1/gi,
  // «**Playwright:** 9 файлов (7 специй + 2 setup) / 47 тестов». Русская числительная
  // форма меняется с последней цифрой: 51 тестов, но 52 теста — поэтому срез «тест*»,
  // а не фиксированное «тестов»: иначе «52 теста» выпал бы из детектора молча.
  /\*\*Playwright:\*\*[^()]*\([^)]*\)\s*\/\s*(\d+)\s*тест[а-яё]/gi,
  // «Playwright E2E (9 файлов = 7 специй + 2 setup, 47 тестов» — SKILL.md.
  /Playwright E2E \(\d+ файлов[^)]*,\s*(\d+) тест[а-яё]/gi,
  // «Playwright (47, включая 8 тестов a11y-проекта)» — блок команд README.
  /Playwright \(\s*(\d+)\s*,/gi,
  // «23 сценариев Playwright» — лендинг и docs/index.html. Версия пакета
  // («Playwright 1.65») сюда не попадает: число стоит после слова.
  /(\d+)\s*(?:сценариев\s+)?Playwright/gi,
];

const SHOWCASE = ["README.ru.md", "src/app/page.tsx", "docs/index.html", SKILL_DOC];

/**
 * Английский README — зеркало русского: счётчиков тестов в нём нет (в SHOWCASE его
 * быть нельзя — анти-вакуум требует число на каждой поверхности), но версии стека
 * названы, и они обязаны читаться тем же детектором.
 */
const STACK_SURFACES = [...SHOWCASE, "README.md"];

// Одна и та же регулярка для проверки SKILL.md и для самопроверки ниже: дублирование
// оставило бы дыру, в которой самопроверка ловит дефект, которого реальный обход не видит.
const DECOMP_RE =
  /(\d+)\s*e2e\s*всего:\s*((?:\d+\s+[a-z0-9]+(?:[._-][a-z0-9]+)*\s*\+\s*)+\d+\s+[a-z0-9]+(?:[._-][a-z0-9]+)*)/gi;
// Имя проекта не может заканчиваться точкой: «8 a11y.» дало бы проект «a11y.» и
// ложный вывод «SKILL называет проект, которого нет в прогоне».
const PAIR_RE = /(\d+)\s+([a-z0-9]+(?:[._-][a-z0-9]+)*)/g;

/**
 * Имена e2e-проектов в прозе SKILL.md («1 auth.setup + 1 setup-viewer + 18 crm»)
 * отличаются от имён в playwright.config.ts (`setup`, `setup-viewer`). Без
 * отображения сравнение дало бы «проект auth.setup отсутствует в конфиге» —
 * то есть гейт краснел бы на правде.
 */
const PROJECT_ALIASES: Record<string, string> = { "auth.setup": "setup" };

/**
 * Живой `playwright test --list`: 1.4с, сервера не поднимает. `minTotal` — нижняя
 * граница анти-вакуума: для выборки по проекту (`--project=a11y`) она заведомо
 * меньше, чем для всего набора, и общий порог в 40 убивал бы такой прогон красным
 * по причине, не связанной с проверяемым числом.
 */
function playwrightList(
  extraArgs: string[] = [],
  minTotal = 40,
): { total: number; byProject: Record<string, number> } {
  const cli = path.join(ROOT, "node_modules", "@playwright", "test", "cli.js");
  const res = spawnSync(process.execPath, [cli, "test", ...extraArgs, "--list"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120_000,
    env: {
      ...process.env,
      CI: "true",
      DATABASE_URL: "file:./ci.db",
      BETTER_AUTH_SECRET: "ci-secret",
      BETTER_AUTH_URL: "http://localhost:3399",
      E2E_PORT: "3399",
    },
  });
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  expect(res.status, `playwright --list завершился кодом ${res.status}: ${out.slice(0, 400)}`).toBe(0);
  const byProject: Record<string, number> = {};
  for (const m of out.matchAll(/^\s*\[([a-z0-9-]+)\] › .*:\d+:\d+ › /gm)) {
    byProject[m[1]] = (byProject[m[1]] ?? 0) + 1;
  }
  const total = Object.values(byProject).reduce((a, b) => a + b, 0);
  // Анти-вакуум: если формат вывода Playwright изменится, парсер вернёт пустую
  // карту, и сравнение ниже стало бы «пусто == пусто».
  expect(total, `--list не распарсился:\n${out.slice(0, 400)}`).toBeGreaterThan(minTotal);
  return { total, byProject };
}

describe("витрина и README публикуют одни и те же числа тестов", () => {
  const list = playwrightList();
  // Источник числа vitest — структурированная строка README (сверяется со
  // свежим прогоном вне набора: часть тестов заводится циклами).
  // Срез «тест*», не «тестов»: числительное меняется с последней цифрой
  // («388 тестов», но «391 тест») — фиксированная форма выпадала бы молча.
  const vitestTotal = Number(
    read("README.ru.md").match(/\*\*Vitest:\*\*\s*\d+\s*файл[а-яё]*\s*\/\s*(\d+)\s*тест[а-яё]*/i)![1],
  );

  it("парсер --list видит ровно те проекты, что объявлены в конфиге", () => {
    const cfgProjects = [...read("playwright.config.ts").matchAll(/name:\s*"([a-z0-9-]+)"/g)].map(
      (m) => m[1],
    );
    expect(Object.keys(list.byProject).sort()).toEqual([...cfgProjects].sort());
  });

  it("ни одно число vitest-тестов на витрине не расходится с README", () => {
    const found = SHOWCASE.flatMap((f) => [
      ...claimsFrom(f, normalize(f), VITEST_PATTERNS),
      ...labelledClaims(f, normalize(f), /Vitest|автотест/i),
    ]);
    const perFile = new Map(SHOWCASE.map((f) => [f, found.filter((c) => c.file === f).length]));
    for (const f of SHOWCASE) {
      expect(perFile.get(f) ?? 0, `детектор не нашёл ни одного числа vitest в ${f}`).toBeGreaterThan(0);
    }
    expect(
      found.filter((c) => c.count !== vitestTotal).map((c) => `${c.file}: «${c.text}»`),
      `vitest-числа должны быть ${vitestTotal}`,
    ).toEqual([]);
  });

  it("ни одно e2e-число на витрине не расходится с прогоном --list", () => {
    const found = SHOWCASE.flatMap((f) => [
      ...claimsFrom(f, normalize(f), E2E_PATTERNS),
      ...labelledClaims(f, normalize(f), /Playwright|e2e|сценариев/i),
    ]);
    const perFile = new Map(SHOWCASE.map((f) => [f, found.filter((c) => c.file === f).length]));
    for (const f of SHOWCASE) {
      expect(perFile.get(f) ?? 0, `детектор не нашёл ни одного e2e-числа в ${f}`).toBeGreaterThan(0);
    }
    expect(
      found.filter((c) => c.count !== list.total).map((c) => `${c.file}: «${c.text}»`),
      `e2e-числа должны быть ${list.total} (замер: ${JSON.stringify(list.byProject)})`,
    ).toEqual([]);
  });

  it("разбивка e2e по проектам в дизайн-скилле совпадает с --list", () => {
    const doc = normalize(SKILL_DOC);
    const runs = [...doc.matchAll(DECOMP_RE)];
    expect(runs.length, "в SKILL.md нет строки «N e2e всего: a project + b project»").toBe(1);
    const pairs = [...runs[0][2].matchAll(PAIR_RE)].map((m) => ({
      project: PROJECT_ALIASES[m[2]] ?? m[2],
      count: Number(m[1]),
    }));
    expect(pairs.length, "разбивка не распарсилась").toBeGreaterThanOrEqual(7);
    expect(
      pairs.filter((p) => !(p.project in list.byProject)).map((p) => p.project),
      "SKILL называет проект, которого нет в прогоне",
    ).toEqual([]);
    expect(
      pairs
        .filter((p) => list.byProject[p.project] !== p.count)
        .map((p) => `${p.project}: заявлено ${p.count}, в прогоне ${list.byProject[p.project]}`),
    ).toEqual([]);
    expect(
      Object.keys(list.byProject).filter((p) => !pairs.some((q) => q.project === p)),
      "SKILL молчит о проекте из прогона",
    ).toEqual([]);
    const sum = pairs.reduce((a, p) => a + p.count, 0);
    expect(Number(runs[0][1]), "итог в строке разбивки не равен сумме слагаемых").toBe(sum);
    expect(sum, "сумма разбивки не равна замеру --list").toBe(list.total);
  });

  it("детекторы витрины ловят расхождение (самопроверка)", () => {
    // Срез «автотест*»: после смены числа падеж меняется («автотестов» → «автотест»),
    // и подсадка по фиксированной форме стала бы тихой недоставкой.
    const planted = normalize("docs/index.html")
      .replace(/(\d+)(\s*автотест[а-яё]*)/, `${vitestTotal + 1}$2`)
      .replace(/(\d+)(\s*e2e\b)/, `${list.total + 2} e2e`);
    const v = claimsFrom("planted", planted, VITEST_PATTERNS).filter((c) => c.count !== vitestTotal);
    const e = claimsFrom("planted", planted, E2E_PATTERNS).filter((c) => c.count !== list.total);
    expect(v.map((c) => c.count)).toContain(vitestTotal + 1);
    expect(e.map((c) => c.count)).toContain(list.total + 2);
    // Разбивка: одно завышенное слагаемое должно ловиться, а не съезжать в итог.
    const brokenPairs = "47 e2e всего: 1 auth.setup + 1 setup-viewer + 19 crm + 1 fields + 4 destructive + 3 naming + 7 palette + 4 viewer + 8 a11y";
    const run = brokenPairs.match(new RegExp(DECOMP_RE.source, "i"));
    expect(run, "искажённая разбивка не распарсилась").not.toBeNull();
    const counts = [...run![2].matchAll(new RegExp(PAIR_RE.source, "g"))].map(
      (m) => `${m[2]}=${m[1]}`,
    );
    expect(counts).toContain("crm=19");
    expect(counts.filter((c) => c.endsWith(".=") || /\.\d/.test(c)), "имя проекта съедает пунктуацию").toEqual([]);
    // Пустой вход не должен «проходить проверку»: ноль найденных чисел — это
    // дыра детектора, а не успех.
    expect(claimsFrom("empty", "", VITEST_PATTERNS)).toHaveLength(0);
    expect(labelledClaims("empty", "", /Vitest/i)).toHaveLength(0);
  });
});

/**
 * Проза про права, лимиты, стек и конвейер CI. Класс дефекта тот же, что #176 и
 * #178: число стоит в документе, а источник правды живёт в коде, конфиге или
 * другом тесте — и до этого гейта их сверяли словами. Замер до гейта (2026-12-01): «все 56
 * процедур», «9 delete-процедур», «17-процедурный админ-контур», «256 KiB»,
 * «тест шлёт 1 МБ», «импорт ограничен 5 МБ», «по умолчанию 10», «max 3 запроса за
 * 10 секунд», «≥32 символов» для секрета, «Node 20.9+» и мажоры стека не
 * проверялись ничем, а отдельный прогон `--project=a11y` README называл
 * «9 a11y-тестов», тогда как прогон выдаёт 10: setup-логин подтягивается как
 * зависимость проекта.
 */

const MATRIX_DOC = "tests/server/procedure-matrix.test.ts";
const CI_DOC = ".github/workflows/ci.yml";

/**
 * Список, зафиксированный в матрице прав: `expect(destructive.sort()).toEqual([…])`.
 * README считает 9 и 17 именно из этих массивов. Цепочка выходит замкнутой:
 * матрица сверяет списки с живым поведением роутера, а гейт сверяет прозу с
 * матрицей — понижение процедуры в правах красным станет в матрице, а враньё
 * документации о ней здесь.
 */
function pinnedList(marker: string): string[] {
  const src = read(MATRIX_DOC);
  const at = src.indexOf(marker);
  expect(at, `в матрице прав нет блока «${marker}» — правь гейт вместе с тестом`).toBeGreaterThan(-1);
  const open = src.indexOf("[", at);
  const items = [...src.slice(open, src.indexOf("]", open)).matchAll(/"([a-zA-Z][\w.]*)"/g)].map((m) => m[1]);
  // Анти-вакуум: схлопнувшийся список дал бы «README: 9 ≠ 0» красным по причине,
  // не связанной с правами, либо — при невнимательной регулярке — «0 == 0» зелёным.
  expect(items.length, `«${marker}» распался в ${items.length} имён`).toBeGreaterThan(4);
  return items.sort();
}

/** Число из исходника, а не из памяти автора теста. */
function numConst(file: string, re: RegExp, label: string): number {
  const m = read(file).match(re);
  expect(m, `${file}: не нашлось константы «${label}» — источник правды переехал, правь гейт`).toBeTruthy();
  return Number(m![1]);
}

/**
 * «тест шлёт N МБ» — это произведение множителей в `repeat(a * b)`, а не первый
 * захват: `repeat(1024 * 1024)` = 1 МиБ. Округлять нельзя: гейт обязан ловить и
 * тело в 512 КиБ, которое проза округлила бы до «1 МБ».
 */
function webhookPayloadMiB(): number {
  const file = "tests/server/verso-webhook.test.ts";
  const m = read(file).match(/repeat\((\d+)\s*\*\s*(\d+)\)/);
  expect(m, `${file}: нет repeat(N * N) — тест с большим телом переехал, правь гейт`).toBeTruthy();
  const bytes = Number(m![1]) * Number(m![2]);
  expect(bytes % (1024 * 1024), `${file}: тело теста не кратно МиБ, README округляет`).toBe(0);
  return bytes / (1024 * 1024);
}

/**
 * Обещание про порядок гейтов на витрине живёт в одном предложении (`p.ciline`).
 * Искать по всему документу нельзя: «Playwright e2e» стоит и в счётчике выше, и
 * тогда порядок считался бы от первого попавшегося упоминания, а не от конвейера.
 */
function showcasePipelineDoc(): string {
  const m = read("docs/index.html").match(/<p class="ciline">([\s\S]*?)<\/p>/);
  expect(m, "docs/index.html: нет абзаца «ciline» с конвейером CI — правь гейт").toBeTruthy();
  return m![1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Дефолт better-auth для `/sign-in*` берётся из special-rule в dist пакета:
 * README называет конкретные 3 запроса и 10 секунд, и после апгрейда эти числа
 * обязан переснимать гейт, а не память.
 */
function betterAuthSignInRule(): { max: number; window: number } {
  const rel = path.join("node_modules", "better-auth", "dist", "api", "rate-limiter", "index.mjs");
  expect(
    fs.existsSync(path.join(ROOT, rel)),
    `${rel} не найден — better-auth переехал, замерь дефолт вручную и обнови гейт`,
  ).toBe(true);
  const src = read(rel);
  const at = src.indexOf('"/sign-in"');
  expect(at, "в dist better-auth нет special-rule с /sign-in").toBeGreaterThan(-1);
  const block = src.slice(at, at + 240);
  const max = block.match(/max:\s*(\d+)/);
  const win = block.match(/window:\s*(\d+)/);
  expect(max && win, "special-rule /sign-in без явных max/window").toBeTruthy();
  return { max: Number(max![1]), window: Number(win![1]) };
}

/**
 * «BETTER_AUTH_SECRET (≥32 символов)» — не пожелание автора README, а порог из
 * dist better-auth. В пакете число названо дважды (условие и текст предупрежде-
 * ния); гейт сверяется только когда оба совпали, иначе он сверяется с половиной
 * правила.
 */
function betterAuthSecretMinChars(): number {
  const rel = path.join("node_modules", "better-auth", "dist", "context", "create-context.mjs");
  expect(fs.existsSync(path.join(ROOT, rel)), `${rel} не найден — better-auth переехал, правь гейт`).toBe(true);
  const src = read(rel);
  const cond = src.match(/length < (\d+)/);
  const warn = src.match(/at least (\d+) characters/);
  expect(cond && warn, "в dist better-auth нет пары «length < N» и «at least N characters»").toBeTruthy();
  expect(Number(cond![1]), "better-auth называет два разных минимума секрета").toBe(Number(warn![1]));
  return Number(warn![1]);
}

/**
 * «Node 20.9+» на витрине — нижняя граница из `engines` установленного next, а не
 * круглое число из памяти: после апгрейда Next минор обязан переехать сам.
 */
function nextNodeFloor(): string {
  const rel = path.join("node_modules", "next", "package.json");
  expect(fs.existsSync(path.join(ROOT, rel)), `${rel} не найден — замерь требование к Node вручную`).toBe(true);
  const pkg = JSON.parse(read(rel)) as { engines?: { node?: string } };
  const spec = pkg.engines?.node ?? "";
  expect(spec, "у next нет engines.node — источник правды переехал").not.toBe("");
  const m = spec.match(/(\d+)\.(\d+)/);
  expect(m, `engines.node «${spec}» без минора — правь гейт`).toBeTruthy();
  return `${m![1]}.${m![2]}`;
}

// Команды, реально стоящие в ci.yml, в том порядке, в котором их читает GitHub.
const CI_STEPS = {
  audit: "npm audit --audit-level=high",
  dbCheck: "npm run db:check",
  vitest: "npm test 2>&1",
  counter: "check-test-count.mjs",
  typegen: "npx next typegen",
  tsc: "npx tsc --noEmit",
  lint: "npm run lint",
  build: "npm run build",
  e2e: "npx playwright test",
} as const;

/** Этап прозы → команда в ci.yml. Порядок пар обязан совпадать в обоих текстах. */
const RU_PIPELINE: Array<[string, string]> = [
  ["audit", CI_STEPS.audit],
  ["drift guard", CI_STEPS.dbCheck],
  ["test", CI_STEPS.vitest],
  ["сверка счётчика", CI_STEPS.counter],
  ["typegen", CI_STEPS.typegen],
  ["tsc", CI_STEPS.tsc],
  ["lint", CI_STEPS.lint],
  ["build", CI_STEPS.build],
  ["e2e", CI_STEPS.e2e],
];

const SHOWCASE_PIPELINE: Array<[string, string]> = [
  ["npm audit", CI_STEPS.audit],
  ["db:check", CI_STEPS.dbCheck],
  ["vitest", CI_STEPS.vitest],
  ["сверка счётчика", CI_STEPS.counter],
  ["tsc", CI_STEPS.tsc],
  ["lint", CI_STEPS.lint],
  ["build", CI_STEPS.build],
  ["Playwright e2e", CI_STEPS.e2e],
];

/**
 * Обещание про конвейер — это порядок, а не набор: шаги могли быть те же, но
 * сборка после e2e. Жалобы возвращаются списком, чтобы самопроверка ниже могла
 * подставить перестановку и увидеть её красной, а не упасть на `expect` внутри
 * чужой функции.
 */
function pipelineComplaints(doc: string, stages: Array<[string, string]>): string[] {
  const ci = read(CI_DOC);
  const out: string[] = [];
  const pairs: Array<{ label: string; docAt: number; ciAt: number }> = [];
  for (const [label, needle] of stages) {
    const docAt = doc.indexOf(label);
    if (docAt < 0) {
      out.push(`в документе не назван этап «${label}»`);
      continue;
    }
    const ciAt = ci.indexOf(needle);
    if (ciAt < 0) {
      out.push(`в ${CI_DOC} нет шага «${needle}» (этап «${label}»)`);
      continue;
    }
    pairs.push({ label, docAt, ciAt });
  }
  for (let i = 1; i < pairs.length; i++) {
    if (pairs[i].docAt <= pairs[i - 1].docAt) {
      out.push(`этап «${pairs[i].label}» в документе идёт раньше «${pairs[i - 1].label}»`);
    }
    if (pairs[i].ciAt <= pairs[i - 1].ciAt) {
      out.push(`шаг «${pairs[i].label}» в ${CI_DOC} идёт раньше «${pairs[i - 1].label}»`);
    }
  }
  return out;
}

const STACK: Array<{ re: RegExp; pkg: string }> = [
  { re: /Next\.js\s+v?(\d+)/g, pkg: "next" },
  { re: /React\s+v?(\d+)/g, pkg: "react" },
  { re: /TypeScript\s+v?(\d+)/g, pkg: "typescript" },
  { re: /Tailwind(?: CSS)?\s+v?(\d+)/g, pkg: "tailwindcss" },
  { re: /tRPC\s+v?(\d+)/g, pkg: "@trpc/server" },
  { re: /Prisma\s+v?(\d+)/g, pkg: "prisma" },
];

const PKG = JSON.parse(read("package.json")) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

function major(spec: string): number {
  return Number(spec.replace(/^[\^~]/, "").split(".")[0]);
}

describe("проза о правах, лимитах, стеке и CI совпадает с кодом", () => {
  const full = playwrightList();
  const a11yRun = playwrightList(["--project=a11y"], 5);
  const deletePinned = pinnedList("expect(destructive.sort())");
  const adminPinned = pinnedList("expect(adminGated.sort())");
  const ru = read("README.ru.md");
  const ciBullet = bulletBlocks(ru).find((b) => /CI гоняет/.test(b));
  /**
   * Числа живут не только в README: дизайн-скилл повторяет права, лимиты и
   * rate-limit, витрины — стек. Правило одно: если поверхность называет число,
   * оно обязано равняться замеру. Требование «детектор что-то нашёл» держится
   * только на поверхности, которая это число обещает называть (`must`), иначе
   * исчезнувшая строка в SKILL.md стала бы зелёной дырой.
   */
  const SURFACES: Array<{ file: string; text: string }> = [
    { file: "README.ru.md", text: ru },
    { file: SKILL_DOC, text: read(SKILL_DOC) },
    { file: "docs/index.html", text: normalize("docs/index.html") },
    { file: "src/app/page.tsx", text: normalize("src/app/page.tsx") },
  ];

  const CLAIMS: Array<{ re: RegExp; want: number; label: string; must: string }> = [
    // `\b` и `\w` в JS считают словами только ASCII, поэтому русское окончание
    // («56 процедур», «56 процедурах») съедается классом букв, а не границей слова.
    {
      re: /(\d+)\s+процедур[А-Яа-яЁё]*/g,
      want: PROCEDURES.length,
      label: "процедур всего (жив appRouter)",
      must: "README.ru.md",
    },
    { re: /(\d+)\s+delete-процедур/g, want: deletePinned.length, label: "delete-процедур (матрица прав)", must: "README.ru.md" },
    {
      re: /(\d+)[- ]процедурн[^.]{0,18}админ|(\d+)\s+админ-процедур[А-Яа-яЁё]*/g,
      want: adminPinned.length,
      label: "админ-контур (матрица прав)",
      must: "README.ru.md",
    },
    {
      re: /(\d+)\s*KiB/g,
      want: numConst("src/lib/verso-webhook.ts", /WEBHOOK_MAX_BODY_BYTES\s*=\s*(\d+)\s*\*\s*1024/, "WEBHOOK_MAX_BODY_BYTES"),
      label: "потолок тела вебхука",
      must: "README.ru.md",
    },
    {
      re: /тест шлёт (\d+)\s*МБ/g,
      want: webhookPayloadMiB(),
      label: "тело, которое шлёт тест",
      must: "README.ru.md",
    },
    {
      re: /импорт ограничен (\d+)\s*МБ/g,
      want: numConst("src/components/import-csv-button.tsx", /MAX_CSV_BYTES\s*=\s*(\d+)\s*\*\s*1024\s*\*\s*1024/, "MAX_CSV_BYTES"),
      label: "потолок CSV-импорта",
      must: "README.ru.md",
    },
    {
      re: /BACKUP_KEEP`?\s*\(по умолчанию (\d+)\)/g,
      want: numConst("scripts/db-backup.mjs", /const DEFAULT_KEEP = (\d+)/, "DEFAULT_KEEP"),
      label: "ротация бэкапов",
      must: "README.ru.md",
    },
    // Срез окончания обязателен: «22 теста» и «16 тестов» — одна и та же величина,
    // а жёсткая форма «тестов» молча выключала детектор ровно на 22.
    { re: /(\d+) тест[а-яё]* a11y-проекта/g, want: full.byProject.a11y, label: "a11y-тестов в проекте", must: "README.ru.md" },
    { re: /те же (\d+) a11y-тест[а-яё]*/g, want: full.byProject.a11y, label: "a11y-тестов в отдельном прогоне", must: "README.ru.md" },
    {
      re: /\+ (\d+) setup-логин/g,
      want: a11yRun.byProject.setup ?? 0,
      label: "setup-зависимость a11y-проекта",
      must: "README.ru.md",
    },
    // `\w` в JS = ASCII, русское окончание «тест**ов**» им не режется.
    { re: /= (\d+) тест[А-Яа-яЁё]* отдельным прогоном/g, want: a11yRun.total, label: "итог --project=a11y", must: "README.ru.md" },
    // Скилл считает a11y своей формулировкой: «a11y-аудит axe-core ×9» — то же число,
    // но другой текст, поэтому детектор с собственной обязательной поверхностью.
    { re: /axe-core ×(\d+)/g, want: full.byProject.a11y, label: "a11y-аудит в дизайн-скилле", must: SKILL_DOC },
    {
      re: /≥(\d+)\s*символ[А-Яа-яЁё]*/g,
      want: betterAuthSecretMinChars(),
      label: "минимум BETTER_AUTH_SECRET (dist better-auth)",
      must: "README.ru.md",
    },
  ];

  it("матрица прав пиннит то же дерево, что живой роутер", () => {
    // Тот же фильтр, что внутри матрицы: хвост пути без имени роутера.
    const deleteLive = PROCEDURES.filter((p) =>
      /(delete|remove|destroy|wipe|purge|clear)/i.test(p.split(".").slice(1).join("")),
    ).sort();
    expect(deleteLive, "delete-процедуры в матрице и в appRouter разошлись").toEqual(deletePinned);
    expect(adminPinned.filter((p) => !PROCEDURES.includes(p)), "матрица пиннит процедуру, которой нет в appRouter").toEqual([]);
    expect(deletePinned.filter((p) => !adminPinned.includes(p)), "delete-процедура выпала из админ-контура").toEqual([]);
  });

  it("каждое число прозы о правах и лимитах равно замеру", () => {
    const bad: string[] = [];
    for (const c of CLAIMS) {
      for (const s of SURFACES) {
        const hits = [...s.text.matchAll(c.re)].map((m) => ({ n: Number(m[1] ?? m[2]), t: m[0].trim().slice(0, 60) }));
        if (hits.length === 0) {
          // Мёртвый детектор — красный только там, где поверхность обязана назвать
          // число; отсутствие необязательного упоминания — не ложь.
          if (s.file === c.must) {
            bad.push(`детектор «${c.label}» не нашёл ни одного числа в ${s.file} — регулярка выключилась`);
          }
          continue;
        }
        for (const h of hits) {
          if (h.n !== c.want) bad.push(`${s.file}: «${h.t}» ≠ ${c.want} — ${c.label}`);
        }
      }
    }
    expect(bad, bad.join("\n")).toEqual([]);
  });

  it("rate-limit из README и дизайн-скилла равен дефолту better-auth", () => {
    const rule = betterAuthSignInRule();
    const bad: string[] = [];
    for (const file of ["README.ru.md", SKILL_DOC]) {
      const text = SURFACES.find((s) => s.file === file)!.text;
      const hits = [...text.matchAll(/max (\d+) запрос[А-Яа-яЁё]*[^.]*?за (\d+) с/g)];
      // Анти-вакуум: исчезнувшая строка про rate-limit — это потерянный контроль,
      // а не «нечего проверять».
      expect(hits.length, `${file}: нет строки про rate-limit better-auth`).toBeGreaterThan(0);
      for (const m of hits) {
        if (Number(m[1]) !== rule.max) bad.push(`${file}: max ${m[1]}, better-auth: ${rule.max}`);
        if (Number(m[2]) !== rule.window) bad.push(`${file}: окно ${m[2]} с, better-auth: ${rule.window} с`);
      }
    }
    expect(bad, bad.join("\n")).toEqual([]);
  });

  it("мажоры стека на витринах равны package.json", () => {
    const bad: string[] = [];
    let found = 0;
    for (const file of STACK_SURFACES) {
      const text = normalize(file);
      for (const s of STACK) {
        for (const m of text.matchAll(s.re)) {
          found++;
          const spec = PKG.dependencies[s.pkg] ?? PKG.devDependencies[s.pkg];
          expect(spec, `package.json: нет зависимости «${s.pkg}»`).toBeTruthy();
          if (Number(m[1]) !== major(spec!)) bad.push(`${file}: «${m[0].trim()}», в package.json «${spec}»`);
        }
      }
    }
    expect(found, "детектор стека не нашёл ни одной версии на витринах").toBeGreaterThan(6);
    expect(bad, bad.join("\n")).toEqual([]);
  });

  it("требование к Node на витрине равно engines у установленного next", () => {
    const floor = nextNodeFloor();
    const bad: string[] = [];
    for (const s of SURFACES) {
      const hits = [...s.text.matchAll(/Node\s+(\d+(?:\.\d+)?)\+/g)];
      // Анти-вакуум держится только на поверхности, которая обязана называть
      // окружение: пропажа требования с лендинга ложью не считается.
      if (hits.length === 0) {
        if (s.file === "docs/index.html") bad.push(`${s.file}: нет «Node X.Y+» — правь гейт`);
        continue;
      }
      for (const h of hits) {
        if (h[1] !== floor) bad.push(`${s.file}: «${h[0]}», у next engines.node: >=${floor}`);
      }
    }
    expect(bad, bad.join("\n")).toEqual([]);
  });

  it("конвейер CI в README и на витрине совпадает с ci.yml по порядку", () => {
    expect(ciBullet, "в README.ru.md нет пункта «CI гоняет»").toBeTruthy();
    expect(pipelineComplaints(ciBullet!, RU_PIPELINE), "README обещает не тот порядок гейтов, что в ci.yml").toEqual([]);
    expect(
      pipelineComplaints(showcasePipelineDoc(), SHOWCASE_PIPELINE),
      "витрина обещает не тот порядок гейтов, что в ci.yml",
    ).toEqual([]);
    expect(
      /cancel-in-progress:\s*true/.test(read(CI_DOC)),
      "README обещает отмену устаревшего прогона, в ci.yml этого нет",
    ).toBe(true);
    expect(
      fs.existsSync(path.join(ROOT, ".github", "workflows", "codeql.yml")),
      "витрина обещает CodeQL отдельным воркфлоу, файла нет",
    ).toBe(true);
  });

  it("гейт ловит подсаженные расхождения (самопроверка)", () => {
    // Подсадкой числа в сам текст проверяется детектор, а не константа: если
    // регулярка выключилась, `plant` вернёт пустой массив и проверка упадёт.
    const plant = (file: string, re: RegExp, value: number): number[] => {
      const source = SURFACES.find((s) => s.file === file)!.text;
      const mutated = source.replace(re, (all: string, ...groups: unknown[]) => {
        // У регулярок с альтернативой заполнена ровно одна группа.
        const hit = groups.find((g) => typeof g === "string") as string | undefined;
        return hit ? all.replace(hit, String(value)) : all;
      });
      return [...mutated.matchAll(re)].map((m) => Number(m[1] ?? m[2]));
    };
    for (const c of CLAIMS) {
      const planted = plant(c.must, c.re, c.want + 7);
      expect(planted.length, `детектор «${c.label}» не увидел подсаженное число в ${c.must}`).toBeGreaterThan(0);
      expect(planted.every((n) => n === c.want + 7), `«${c.label}»: подсадка не прошла в детектор`).toBe(true);
    }
    // Подсадка по всему тексту: мажор Next назван в README дважды, и без флага
    // /g второй «Next.js 16» уцелел бы — гейт молчал бы на однократной лжи.
    const stackPlanted = normalize("README.ru.md").replace(STACK[0].re, "Next.js 999");
    expect([...stackPlanted.matchAll(STACK[0].re)].map((m) => Number(m[1]))).toEqual([999, 999]);
    // Английское зеркало проверяется тем же детектором — подсадка видна и там.
    const enPlanted = normalize("README.md").replace(STACK[0].re, "Next.js 999");
    expect([...enPlanted.matchAll(STACK[0].re)].map((m) => Number(m[1]))).toEqual([999]);
    // Версии проверяются так же: подменяем минимум Node в тексте витрины — если
    // детектор его не видит, «Node 20.9+» мог бы разъехаться с engines навсегда.
    const nodePlanted = normalize("docs/index.html").replace(/Node\s+(\d+(?:\.\d+)?)\+/g, "Node 99.9+");
    const plantedVersions = [...nodePlanted.matchAll(/Node\s+(\d+(?:\.\d+)?)\+/g)].map((m) => m[1]);
    expect(plantedVersions, "детектор версии Node не увидел подсаженное число").toEqual(["99.9"]);
    expect(plantedVersions[0], "подсадка Node совпала с настоящим engines — детектор не работает").not.toBe(nextNodeFloor());
    expect(
      pipelineComplaints(showcasePipelineDoc(), [...SHOWCASE_PIPELINE].reverse()).length,
      "перестановка этапов на витрине не ловится",
    ).toBeGreaterThan(0);
    expect(
      pipelineComplaints(ciBullet!, [...RU_PIPELINE].reverse()).length,
      "перестановка этапов конвейера не ловится",
    ).toBeGreaterThan(0);
    expect(pipelineComplaints("", RU_PIPELINE).length, "пустой текст не должен «проходить» проверку").toBeGreaterThan(0);
  });
});

/**
 * PROMPT.md — ещё одна поверхность чисел: он лежит в репозитории и его читает
 * агент перед работой. Живые счётчики тестов из него убраны (#174: там жил
 * «388 vitest (49 файлов) + 50 e2e, a11y 8» при замеренных в тот же день 405 / 50 / 55 /
 * 9), потому что синхронизировать движущееся число в файле без гейта невозможно.
 * Два структурных числа остались — и оба берутся из дерева, а не из памяти автора.
 */
describe("числа в PROMPT.md равны дереву", () => {
  const PROMPT_DOC = read("PROMPT.md");
  const getAllLineRe = /^- \d+ \S+ `getAll` \(/;
  const a11yPagesRe = /a11y\s+\S+\s+(\d+)\s+страниц/;
  // matchAll требует /g; детектор через .match() остаётся однократным.
  const a11yPagesReG = new RegExp(a11yPagesRe.source, "g");

  it("число и список getAll-процедур равны живому роутеру", () => {
    const live = PROCEDURES.filter((p) => p.endsWith(".getAll"))
      .map((p) => p.slice(0, -".getAll".length))
      .sort();
    const line = PROMPT_DOC.split("\n").find((l) => getAllLineRe.test(l));
    expect(line, "в PROMPT.md нет строки «N процедур getAll(…» — правь гейт").toBeTruthy();
    const claimed = Number(line!.match(/^- (\d+)/)![1]);
    const paren = line!.match(/\(([^)]*)\)/);
    expect(paren, "список роутеров не в скобках — правь гейт").toBeTruthy();
    const named = [...paren![1].matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    expect(named.length, "детектор не вытащил ни одного имени из списка").toBeGreaterThan(0);
    expect(claimed, `PROMPT.md называет ${claimed} getAll-процедур, в appRouter ${live.length}`).toBe(live.length);
    expect(named.slice().sort(), "PROMPT.md называет не тот список getAll-роутеров").toEqual(live);
  });

  it("число a11y-страниц равно целям в e2e/a11y.spec.ts", () => {
    const spec = read(path.join("e2e", "a11y.spec.ts"));
    // Волна 3: карточки записей открываются как page.goto("/deals/" + id) — id живёт в
    // базе, литерала целиком нет. Прежняя регулярка требовала закрывающую скобку сразу
    // после кавычки и такие цели не видела: «15 страниц» в PROMPT.md выглядело бы
    // враньём, а гейт — зелёным. Берём первую строковуюLiteral-аргумент, чем бы он ни
    // заканчивался; вызов с переменной (page.goto(listPath)) не считается — цели нет.
    const targets = [...new Set([...spec.matchAll(/page\.goto\(\s*"([^"]+)"/g)].map((m) => m[1]))];
    expect(targets.length, "в e2e/a11y.spec.ts не найдено ни одного page.goto — правь гейт").toBeGreaterThan(0);
    // Позитивный контроль детектора: склеенные литералы обязаны попадать в список,
    // иначе «число страниц» снова начнёт считаться по половине спеки.
    expect(
      targets.filter((t) => t.endsWith("/")).length,
      `детектор потерял деталь-цели, найдено только: ${targets.join(" ")}`,
    ).toBeGreaterThanOrEqual(5);
    const claim = PROMPT_DOC.match(a11yPagesRe);
    expect(claim, "в PROMPT.md нет «a11y покрывает N страниц» — правь гейт").toBeTruthy();
    expect(
      Number(claim![1]),
      `PROMPT.md говорит про ${claim![1]} страниц, спека ходит на ${targets.length}: ${targets.join(" ")}`,
    ).toBe(targets.length);
  });

  it("число @@index в схеме равно заявленному в PROMPT.md", () => {
    // Класс дефекта: миграция с новым индексом легла в дерево, PROMPT.md остался
    // на прежнем замере, и ни один гейт этого не заметил — «замер grep -c» был
    // только словами.
    const live = (read(path.join("prisma", "schema.prisma")).match(/@@index\(/g) ?? []).length;
    expect(live, "в схеме нет ни одного @@index — правь гейт").toBeGreaterThan(0);
    const claim = PROMPT_DOC.match(/Индексы: (\d+) `@@index`/);
    expect(claim, "в PROMPT.md нет строки «Индексы: N `@@index`» — правь гейт").toBeTruthy();
    expect(Number(claim![1]), `PROMPT.md заявляет ${claim![1]} @@index, в схеме ${live}`).toBe(live);
  });

  it("гейт PROMPT.md ловит подсаженные числа (самопроверка)", () => {
    const liveGetAll = PROCEDURES.filter((p) => p.endsWith(".getAll")).length;
    const plantedGetAll = PROMPT_DOC.replace(/^- (\d+)(?= \S+ `getAll`)/m, `- ${liveGetAll + 33}`);
    const seenGetAll = plantedGetAll.split("\n").find((l) => getAllLineRe.test(l));
    expect(seenGetAll, "подмена числа getAll выключила детектор строки").toBeTruthy();
    expect(
      Number(seenGetAll!.match(/^- (\d+)/)![1]),
      "детектор getAll не увидел подсаженное число",
    ).toBe(liveGetAll + 33);

    const seenPages = [...PROMPT_DOC.matchAll(a11yPagesReG)].map((m) => Number(m[1]));
    expect(seenPages.length, "детектор a11y-страниц не нашёл ни одного числа").toBeGreaterThan(0);
    const plantedPages = PROMPT_DOC.replace(a11yPagesRe, (all) => all.replace(String(seenPages[0]), String(seenPages[0] + 5)));
    expect(
      [...plantedPages.matchAll(a11yPagesReG)].map((m) => Number(m[1]))[0],
      "детектор a11y-страниц не увидел подсаженное число",
    ).toBe(seenPages[0] + 5);

    const liveIndexes = (read(path.join("prisma", "schema.prisma")).match(/@@index\(/g) ?? []).length;
    const plantedIndexes = PROMPT_DOC.replace(/Индексы: \d+(?= `@@index`)/, `Индексы: ${liveIndexes + 7}`);
    expect(
      Number(plantedIndexes.match(/Индексы: (\d+) `@@index`/)![1]),
      "детектор @@index не увидел подсаженное число",
    ).toBe(liveIndexes + 7);
  });
});

/**
 * #174: «Все N роутеров обязаны брать схемы из validation.ts» — нормативное число,
 * и оно врёт не меньше пользовательского: скилл называл 8, когда `../validation`
 * импортируют десять файлов роутеров. Источник правды — обход `src/server/routers`,
 * а не память автора списка; имена сопоставляются с примонтированными ключами.
 */
describe("список роутеров валидации в SKILL.md равен диску", () => {
  const ROUTER_DIR = path.join(ROOT, "src", "server", "routers");
  const camel = (f: string) => f.replace(/\.ts$/, "").replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
  const importing = fs
    .readdirSync(ROUTER_DIR)
    .filter((f) => f.endsWith(".ts") && f !== "_app.ts")
    .filter((f) => /from "\.\.\/validation"/.test(fs.readFileSync(path.join(ROUTER_DIR, f), "utf8")))
    .map(camel)
    .sort();

  it("скилл называет те роутеры, что реально импортируют validation", () => {
    const claim = read(SKILL_DOC).match(/Все (\d+) роутеров?\s*\(([^)]*)\)/);
    expect(claim, "в SKILL.md нет фразы «Все N роутеров (…)» — правь гейт").toBeTruthy();
    // Анти-вакуум: пустой обход дал бы «0 == 0» и зелёный вердикт о нормативе.
    expect(importing.length, "ни один роутер не импортирует ../validation — источник правды переехал").toBeGreaterThan(4);
    expect(
      importing.filter((n) => !ROUTERS.includes(n)),
      `имена с диска не совпали с ключами appRouter (${ROUTERS.join(" ")}) — правь сопоставление`,
    ).toEqual([]);
    expect(
      Number(claim![1]),
      `SKILL: ${claim![1]} роутеров, а validation импортируют ${importing.length}: ${importing.join("/")}`,
    ).toBe(importing.length);
    const named = claim![2].split("/").map((s) => s.trim()).filter(Boolean).sort();
    expect(named.length, "детектор не вытащил имена из списка в скобках").toBeGreaterThan(4);
    expect(named, `SKILL называет не тот список: диск — ${importing.join("/")}`).toEqual(importing);
  });

  it("детектор ловит подсаженные число и имя (самопроверка)", () => {
    const planted = `Все ${importing.length + 3} роутеров (${importing.slice(1).join("/")})`;
    const m = planted.match(/Все (\d+) роутеров?\s*\(([^)]*)\)/);
    expect(m, "подмена выключила детектор фразы").toBeTruthy();
    expect(Number(m![1]), "детектор не увидел подсаженное число").toBe(importing.length + 3);
    expect(
      m![2].split("/").map((s) => s.trim()).sort(),
      "детектор не увидел выпавшее из списка имя",
    ).not.toEqual(importing);
  });
});
