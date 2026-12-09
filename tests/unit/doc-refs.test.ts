import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Ссылки вида `src/proxy.ts:42-44` — утверждение о дереве: по ним читатель идёт
 * проверять контракт, не включая поиск по репозиторию. Класс дефекта найден при
 * аудите W-серии: два комментария в corvid ссылались на `src/lib/webhook.ts`
 * строки 185 и 189 — файла с таким путём в corvid нет вовсе (это путь verso), а
 * номера строк относились к чужому дереву, которое смещается независимо. Такая
 * ссылка не падает и не краснеет — она просто ведёт в никуда, поэтому проверяется
 * гейтом.
 *
 * Проверяются четыре свойства: файл разрешается внутри репозитория однозначно,
 * номер строки не вышел за файл, строка не пустая и не одна закрывающая скобка,
 * и названная в цитате константа (SCREAMING_SNAKE от 10 символов) стоит в
 * окрестности указанной строки.
 *
 * Межрепо-ссылки номером строки запрещены: соседнее дерево не входит в поставку и
 * проверить его отсюда нельзя. Такие цитаты пишутся именем символа
 * (`deliverWebhook`), а не адресом.
 *
 * Поиск идёт по токенам, а не регуляркой по всей строке: паттерн с классом
 * символов, включающим точку, на длинной строке разворачивается квадратично.
 * Измерено на этом дереве: регуляркой по src/ — 4.9 с, из них 7.2 с на
 * сгенерированном `src/generated/prisma/internal/class.ts` со строкой в 83 667
 * символов; токенами — доли миллисекунды. Сгенерированные и игнорируемые
 * каталоги из обхода исключены: их в поставке нет, а цитат в них быть не может.
 */

const ROOT = process.cwd();
const SKIP_DIRS = new Set(["node_modules", ".next", "generated", "coverage", "dist", "build"]);

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function walk(absDir: string, re: RegExp, acc: string[] = []): string[] {
  if (!fs.existsSync(absDir)) return acc;
  for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
    const full = path.join(absDir, ent.name);
    if (ent.isDirectory()) {
      if (!SKIP_DIRS.has(ent.name)) walk(full, re, acc);
    } else if (re.test(ent.name)) acc.push(full);
  }
  return acc;
}

const SOURCES = [
  ...walk(path.join(ROOT, "src"), /\.(tsx?|css)$/),
  ...walk(path.join(ROOT, "tests"), /\.tsx?$/),
  ...walk(path.join(ROOT, "e2e"), /\.tsx?$/),
]
  .map((f) => path.relative(ROOT, f).replace(/\\/g, "/"))
  .sort();

// Цели цитат — шире, чем множество проверяемых файлов. Обходим на комментариях
// код (`src`/`tests`/`e2e`), а разрешать ссылку обязаны по всему дереву поставки:
// `scripts/seed-demo.mjs`, `prisma/schema.prisma`, `README.md` — живые файлы этого
// репозитория, и честная ссылка на них не дефект. Прежняя граница совпадала с
// обходом, из-за чего правда называлась «файла нет в этом репозитории»; каталоги
// сборки и скрытые (`.next`, `.git`, `.agents`) исключаем: их в поставке нет, и
// вести в них ссылка не должна.
const DOT_OR_SKIP = (name: string) => SKIP_DIRS.has(name) || name.startsWith(".");
const REF_EXT = /\.(ts|tsx|css|prisma|json|md|mjs)$/;

function walkTree(absDir: string, acc: string[] = []): string[] {
  for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
    const full = path.join(absDir, ent.name);
    if (ent.isDirectory()) {
      if (!DOT_OR_SKIP(ent.name)) walkTree(full, acc);
    } else if (REF_EXT.test(ent.name)) acc.push(full);
  }
  return acc;
}

const TARGETS = walkTree(ROOT)
  .map((f) => path.relative(ROOT, f).replace(/\\/g, "/"))
  .sort();
const TARGET_SET = new Set(TARGETS);

const TOKEN = /[^A-Za-z0-9_.[\]:/-]+/;
// Имя обязано содержать хотя бы один «словесный» символ: `.ts:12` — не цитата.
const REF = /^((?:[\w.[\]/-]*\w)\.(?:ts|tsx|css|prisma|json|md|mjs)):(\d+)(?:-(\d+))?$/;
const CLOSER = /^[)\]}]+[,;]?$/;
const SYMBOL = /\b[A-Z][A-Z0-9_]{9,}\b/g;
const SYMBOL_WINDOW = 3;
// Потолок длины токена: дальше линейный разбор перестаёт быть линейным, а
// осмысленной цитаты такой длины в комментариях не бывает.
const MAX_TOKEN = 200;

function refViolations(rel: string, text: string): string[] {
  const lines = text.split(/\r?\n/);
  const bad: string[] = [];
  const resolve = (target: string): string | null => {
    const clean = target.replace(/^\//, "");
    if (TARGET_SET.has(clean)) return clean;
    const sibling = path.posix.join(path.dirname(rel), clean);
    if (TARGET_SET.has(sibling)) return sibling;
    const matches = TARGETS.filter((r) => r === clean || r.endsWith(`/${clean}`));
    return matches.length === 1 ? matches[0] : null;
  };

  lines.forEach((line, idx) => {
    for (const tok of line.split(TOKEN)) {
      if (tok.length === 0 || tok.length > MAX_TOKEN) continue;
      const m = REF.exec(tok);
      if (!m) continue;
      const start = Number(m[2]);
      const end = Number(m[3] ?? m[2]);
      const label = `${m[1]}:${m[2]}${m[3] ? `-${m[3]}` : ""}`;
      const target = resolve(m[1]);
      if (!target) {
        bad.push(`«${label}» в ${rel}:${idx + 1}: файла нет в этом репозитории (или ссылка неоднозначна)`);
        continue;
      }
      if (start < 1 || end < start) {
        bad.push(`«${label}» в ${rel}:${idx + 1}: пустой диапазон строк`);
        continue;
      }
      const targetLines = read(target).split(/\r?\n/);
      if (end > targetLines.length) {
        bad.push(`«${label}» в ${rel}:${idx + 1}: вне длины ${target} (${targetLines.length})`);
        continue;
      }
      const hit = targetLines[start - 1].trim();
      if (hit === "") {
        bad.push(`«${label}» в ${rel}:${idx + 1}: строка ${target}:${start} пуста`);
        continue;
      }
      if (CLOSER.test(hit)) {
        bad.push(`«${label}» в ${rel}:${idx + 1}: строка ${target}:${start} — «${hit}», не код`);
        continue;
      }
      const claimed = [
        ...new Set(lines.slice(Math.max(0, idx - 2), idx + 3).join("\n").match(SYMBOL) ?? []),
      ];
      const around = targetLines
        .slice(Math.max(0, start - 1 - SYMBOL_WINDOW), end + SYMBOL_WINDOW)
        .join("\n");
      for (const sym of claimed) {
        if (!around.includes(sym)) {
          bad.push(`«${label}» в ${rel}:${idx + 1}: ${sym} нет в строках ${target}:${start}-${end}`);
        }
      }
    }
  });
  return bad;
}

function countRefs(rel: string, text: string): number {
  let n = 0;
  for (const line of text.split(/\r?\n/)) {
    for (const tok of line.split(TOKEN)) {
      if (tok.length > 0 && tok.length <= MAX_TOKEN && REF.test(tok)) n += 1;
    }
  }
  return n;
}

describe("ссылки «файл:строка» в комментариях ведут на правду", () => {
  it("каждая ссылка разрешима и указывает на живую строку этого репозитория", () => {
    const bad: string[] = [];
    let refs = 0;
    for (const rel of SOURCES) {
      const text = read(rel);
      refs += countRefs(rel, text);
      bad.push(...refViolations(rel, text));
    }
    // Анти-вакуум: пустой обход или сломанный паттерн сделали бы проверку
    // вечно зелёной, а README продолжал бы утверждать обратное. На дереве этого
    // коммита ссылок шесть; граница на пять ловит выключенный паттерн, не
    // краснея от одной безобидной правки комментария. Падать ниже пяти значит
    // возвращать ссылки в код, а не двигать цифру сюда.
    expect(SOURCES.length, "обход не нашёл исходников — путь корня неверен").toBeGreaterThan(50);
    expect(refs, "ссылок «файл:строка» меньше пяти — паттерн больше не ловит текст").toBeGreaterThanOrEqual(5);
    expect(bad, bad.join("\n")).toEqual([]);
  });

  it("детектор ловит каждый из четырёх дефектов (самопроверка)", () => {
    const file = "src/lib/verso-webhook.ts";
    const lines = read(file).split(/\r?\n/);
    const blankAt = lines.findIndex((l) => l.trim() === "") + 1;
    const closerAt = lines.findIndex((l) => CLOSER.test(l.trim())) + 1;
    const skewLine = lines.findIndex((l) => l.includes("WEBHOOK_MAX_SKEW_MS =")) + 1;
    expect(blankAt, "в файле нет пустой строки").toBeGreaterThan(0);
    expect(closerAt, "в файле нет строки-скобки").toBeGreaterThan(0);
    expect(skewLine, "окно расхождения часов не найдено").toBeGreaterThan(0);

    const MISSING = `zz-${"ghost"}-file.ts`;
    // Разрешение шире обхода: ссылка на файл вне src/tests/e2e обязана сходиться,
    // а выход за его длины — по-прежнему краснеть. Без этой пары расширяющий
    // список TARGETs мог бы молча остаться пустым и вернуть прежнюю ложь.
    const OUTSIDE = TARGETS.find((t) => !SOURCES.includes(t) && t.startsWith("scripts/"));
    expect(OUTSIDE, "вне обхода нет ни одного файла — множество целей схлопнулось").toBeTruthy();
    const outsideLines = read(OUTSIDE!).split(/\r?\n/);
    const outsideLive = outsideLines.findIndex((l) => l.trim() !== "" && !CLOSER.test(l.trim())) + 1;
    expect(outsideLive, "в файле вне обхода нет живой строки").toBeGreaterThan(0);
    const probes: Array<[string, number]> = [
      [`// нет такого файла: ${MISSING}:5`, 1],
      [`// вне файла: ${file}:100000`, 1],
      [`// пустая строка: ${file}:${blankAt}`, 1],
      [`// на скобку: ${file}:${closerAt}`, 1],
      [`// константа WEBHOOK_MAX_SKEW_MS — ${file}:${skewLine + 40}`, 1],
      [`// константа WEBHOOK_MAX_SKEW_MS — ${file}:${skewLine}`, 0],
      [`// файл вне обхода, но из дерева: ${OUTSIDE}:${outsideLive}`, 0],
      [`// файл вне обхода, строка вне файла: ${OUTSIDE}:${outsideLines.length + 1}`, 1],
    ];
    for (const [sample, expected] of probes) {
      const found = refViolations("tests/unit/probe.ts", sample);
      expect(found, `проверка не нашла дефект в: ${sample}`).toHaveLength(expected);
      if (expected === 0) expect(countRefs("tests/unit/probe.ts", sample)).toBe(1);
    }
  });

  it("токенами, а не строкой: длинная минифицированная строка не вешает гейт", () => {
    // Регрессия на найденном: на строке в 83 667 символов regex-обход давал
    // секунды; проверка обязана оставаться линейной и не находить фантомов.
    const monster = `${"a".repeat(60_000)}.ts:12 ${"b".repeat(20_000)}.json:3-4`;
    const started = Date.now();
    const found = refViolations("src/generated/monster.ts", `// ${monster}`);
    const elapsed = Date.now() - started;
    expect(found).toEqual([]);
    expect(elapsed, `разбор одной строки занял ${elapsed} мс — паттерн квадратичен`).toBeLessThan(500);
  });
});
