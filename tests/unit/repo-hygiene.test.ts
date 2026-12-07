import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * Локальный прогон пишет артефакты прямо в рабочее дерево (`.gate2.log`,
 * `ci.db-wal`, `dev.db`, `e2e/.auth.json`, `src/generated/`, `backups/`). Всё,
 * чего `.gitignore` не накрывает, уезжает в репозиторий первым же `git add -A`, и
 * дыра видна только уже в удалённой ветке. Поэтому файл исключений проверяется
 * как код: по реальному списку путей, которые проект производит, матчером,
 * который соблюдает порядок правил git (позднее переопределяет, `!` возвращает
 * файл из игнора).
 *
 * `*.log` появился здесь не «на всякий случай»: до него `.gate2.log`, который
 * пишет `gate2.sh`, оставался единственным файлом дерева, не накрытым ни одним
 * правилом, — `find` по дереву дал его одного.
 */

const ROOT = process.cwd();

type Rule = { negated: boolean; re: RegExp };

function escapeSegment(seg: string): string {
  return seg.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
}

function compile(raw: string): Rule | null {
  let p = raw.trim();
  if (!p || p.startsWith("#")) return null;
  let negated = false;
  if (p.startsWith("!")) {
    negated = true;
    p = p.slice(1);
  }
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  // Правило со слэшем привязано к корню репозитория, без слэша — имени на любой
  // глубине. Это правило git, а не упрощение теста.
  const anchored = p.startsWith("/") || p.includes("/");
  if (p.startsWith("/")) p = p.slice(1);
  const body = p.split("/").map(escapeSegment).join("/");
  const prefix = anchored ? "^" : "^(?:.*/)?";
  return { negated, re: new RegExp(`${prefix}${body}${dirOnly ? "(?:/.*)?$" : "/?$"}`) };
}

function match(rules: Rule[], target: string): boolean {
  let ignored = false;
  for (const rule of rules) if (rule.re.test(target)) ignored = !rule.negated;
  return ignored;
}

function decide(rules: Rule[], target: string): boolean {
  const parts = target.split("/");
  // Каталог, попавший под игнор, закрывает всё внутри себя, и вернуть оттуда
  // файл правилом `!` в git нельзя. Без обхода предков `/node_modules` и
  // `/coverage` (в .gitignore они без слэша на конце) считались бы не
  // покрывающими `node_modules/…` — то есть тест ругался бы на репо, а не на
  // собственный матчер.
  for (let depth = 1; depth < parts.length; depth += 1) {
    if (match(rules, parts.slice(0, depth).join("/"))) return true;
  }
  return match(rules, target);
}

const rules = fs
  .readFileSync(path.join(ROOT, ".gitignore"), "utf8")
  .split(/\r?\n/)
  .map(compile)
  .filter((r): r is Rule => r !== null);

function isIgnored(target: string): boolean {
  return decide(rules, target);
}

const ARTEFACTS = [
  ".gate2.log",
  "gate2.log",
  "ci.db",
  "ci.db-shm",
  "ci.db-wal",
  "dev.db-journal",
  "test.db",
  "next-env.d.ts",
  "tsconfig.tsbuildinfo",
  "node_modules/better-sqlite3/package.json",
  ".next/BUILD_ID",
  "coverage/lcov.info",
  "test-results/.last-run.json",
  "playwright-report/index.html",
  "e2e/.auth.json",
  "e2e/.auth-viewer.json",
  "src/generated/prisma/client.ts",
  "backups/corvid-2026-11-30.db",
  // Волна A: бэкап публикуется через временный файл, а тестовый прогон держит
  // изолированную директорию — оба артефакта обязаны оставаться в дереве локально.
  "backups/db-drift/corvid-20261207-140320.db.tmp-4242",
  "backup-restore-drift.db-wal",
  // Про staging-имя: `db-restore` пишет цель через `${target}.restoring-<pid>.db`,
  // и суффикс .db нужен ровно затем, чтобы сайдкары попали под `*.db-wal`.
  "backup-restore-drift.db.restoring-4242.db-shm",
  // #186: проба `prisma migrate status` на временной базе создала `status-probe.db`
  // в корне дерева — ни `ci.db`, ни `test.db` её не накрывали. Класс «любая .db»
  // закрывает и следующий запуск с другим именем.
  "status-probe.db",
  "prisma/tmp-verify.db",
  ".env",
  ".env.local",
];

const SOURCES = [
  "prisma/schema.prisma",
  "src/server/routers/_app.ts",
  "README.ru.md",
  ".env.example",
  "tests/unit/repo-hygiene.test.ts",
  "docs/index.html",
];

describe("рабочее дерево не может протечь в репозиторий", () => {
  it("списки артефактов, исходников и правил непустые (анти-вакуум)", () => {
    expect(rules.length).toBeGreaterThan(15);
    expect(ARTEFACTS.length).toBeGreaterThan(15);
    // «Пустой список правил → ничего не игнорируется» краснит проверку ниже по
    // правильной причине; пустой список артефактов выродил бы её в вакуум.
    expect(SOURCES.length).toBeGreaterThan(4);
  });

  it("каждый артефакт локального прогона игнорируется", () => {
    expect(ARTEFACTS.filter((p) => !isIgnored(p))).toEqual([]);
  });

  it("исходники и обязательные файлы не игнорируются", () => {
    // `.env.example` — единственный файл с `!`-исключением: без него README-шаг
    // «cp .env.example .env» не работал бы после клонирования.
    expect(SOURCES.filter((p) => isIgnored(p))).toEqual([]);
  });

  it("матчер читает git-семантику (самопроверка гейта)", () => {
    const probe = (lines: string[], target: string) =>
      decide(lines.map(compile).filter((r): r is Rule => r !== null), target);
    expect(probe(["*.log"], "a/gate2.log")).toBe(true);
    expect(probe(["/coverage"], "deep/coverage/x.js")).toBe(false);
    expect(probe(["/coverage"], "coverage/x.js")).toBe(true);
    expect(probe(["build/", "!build/keep.txt"], "build/keep.txt")).toBe(true);
    expect(probe([".env*", "!.env.example"], ".env.example")).toBe(false);
    expect(probe([".env*", "!.env.example"], ".env.local")).toBe(true);
    expect(probe(["e2e/.auth.json"], "e2e/nested/.auth.json")).toBe(false);
    expect(probe(["# *.log", "", "   "], "x.log")).toBe(false);
  });
});
