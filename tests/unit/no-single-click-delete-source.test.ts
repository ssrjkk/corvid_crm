import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"

/**
 * Гейт #166 по ширине: ни один разрушительный вызов не висит на onClick.
 *
 * Поведенческая часть гейта — e2e/destructive-confirm.spec.ts (три реальных
 * места, полный круг «диалог → отмена/Escape → подтверждение»). Она проверяет
 * то, что уже есть, но не замечает новое место, добавленное завтра одной
 * строкой `onClick={() => removeX.mutate(...)}`. Здесь — обратная сторона:
 * скан по всем .tsx в src ищет именно такую формулу и требует, чтобы её не
 * было, кроме точечно согласованного исключения.
 *
 * Исключение (этап воронки) обосновано и защищено поведенчески в том же e2e:
 * сервер отклоняет удаление непустого этапа (pipeline.deleteStage → CONFLICT),
 * кнопка недоступна при сделках на этапе, данные пользователя не теряются.
 *
 * Самовалидация сканера обязательна: без позитивного контроля «ноль найденных
 * нарушений» неотличим от «сканер ничего не увидел» — тот же класс дефекта,
 * что с пустым контрастным прогоном в .evidence/corvid-ui.
 */

const SRC = path.join(process.cwd(), "src")
const DESTRUCTIVE = /^(delete|remove|destroy|revoke|purge|clear)/i
const ONCLICK_MUTATE = /onClick=\{[^{}]*?\b([A-Za-z_$][\w$]*)\.mutate\(/g

/** Полностью согласованные одиночные клики: файл + имя мутации. */
const ALLOWED = new Set(["app/(dashboard)/settings/page.tsx:removeStage"])

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.name.endsWith(".tsx")) out.push(full)
  }
  return out
}

const files = walk(SRC)
const rel = (file: string) => path.relative(SRC, file).replace(/\\/g, "/")

type Hit = { where: string; mutation: string; line: number }

function findDestructiveOnClicks(): Hit[] {
  const hits: Hit[] = []
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8")
    for (const match of text.matchAll(ONCLICK_MUTATE)) {
      const mutation = match[1]
      if (!DESTRUCTIVE.test(mutation)) continue
      hits.push({
        where: rel(file),
        mutation,
        line: text.slice(0, match.index).split("\n").length,
      })
    }
  }
  return hits
}

const hits = findDestructiveOnClicks()
const labels = hits.map((hit) => `${hit.where}:${hit.line} → ${hit.mutation}.mutate`)

describe("Разрушительные действия не исполняются по одному клику (#166)", () => {
  it("сканер видит исходники и эталонное исключение", () => {
    // Позитивный контроль: если эти две строки зелёные, пустой список нарушений
    // ниже означает «нарушений нет», а не «мы ничего не нашли».
    expect(files.length).toBeGreaterThan(40)
    expect(
      labels.filter((label) =>
        /^app\/\(dashboard\)\/settings\/page\.tsx:\d+ → removeStage\.mutate$/.test(label),
      ).length,
    ).toBe(1)
  })

  it("единственный клик остаётся только на согласованном этапе воронки", () => {
    const unexpected = hits
      .filter((hit) => !ALLOWED.has(`${hit.where}:${hit.mutation}`))
      .map((hit) => `${hit.where}:${hit.line} → ${hit.mutation}.mutate`)
    expect(unexpected).toEqual([])
  })

  it("все три места удаления записей идут через ConfirmDelete", () => {
    for (const where of [
      "app/(dashboard)/deals/page.tsx",
      "app/(dashboard)/invoices/page.tsx",
      "app/(dashboard)/settings/page.tsx",
    ]) {
      const text = fs.readFileSync(path.join(SRC, where), "utf8")
      expect(text, where).toContain('import { ConfirmDelete } from "@/components/confirm-delete"')
    }
    const confirmSites = files.filter((file) =>
      fs.readFileSync(file, "utf8").includes("<ConfirmDelete"),
    )
    expect(confirmSites.map(rel).sort()).toEqual([
      "app/(dashboard)/deals/page.tsx",
      "app/(dashboard)/invoices/page.tsx",
      "app/(dashboard)/settings/page.tsx",
    ])
  })

  it("каждая подписка на серверное удаление живёт в странице с ConfirmDelete", () => {
    // Отдельно от сканера выше: тот опознаёт одиночный клик по имени переменной
    // (delete*/remove*), и хук, названный `trash` или `drop`, проскочил бы его.
    // Здесь имя не нужно — считаем саму подписку `trpc.<router>.delete`, чьи
    // обработчики обязаны вести в диалог.
    //
    // Замер поверхности разрушительных процедур (`grep -rn "\.delete\b" src/server`):
    // 9 штук — activity, company, contact, customField, deal, invoice,
    // pipelineStage, project, task. В UI подписаны только три из них (плюс
    // pipelineStage: removeStage, согласованное исключение), поэтому список ниже
    // — про реально доступные удаления, а не про то, чего в интерфейсе нет.
    const wired = files
      .filter((file) => /trpc\.[A-Za-z0-9_]+\.(delete|remove)\w*\.useMutation/.test(fs.readFileSync(file, "utf8")))
      .map(rel)
      .sort()
    expect(wired).toEqual([
      "app/(dashboard)/deals/page.tsx",
      "app/(dashboard)/invoices/page.tsx",
      "app/(dashboard)/settings/page.tsx",
    ])
    // Позитивный контроль: пустой список неотличим от сломанной регулярки.
    expect(wired.length).toBeGreaterThan(0)
  })

  it("ConfirmDelete построен на alertdialog, а не на обычном dialog", () => {
    const component = fs.readFileSync(path.join(SRC, "components/confirm-delete.tsx"), "utf8")
    expect(component).toContain('from "@/components/ui/alert-dialog"')
    expect(component).toContain("<AlertDialogAction")
    // Сам примитив обязан тянуть Base UI AlertDialog — иначе браузер отдаст роль
    // dialog, а не alertdialog, и экранный читатель не объявит действие как опасное.
    const primitive = fs.readFileSync(path.join(SRC, "components/ui/alert-dialog.tsx"), "utf8")
    expect(primitive).toContain("@base-ui/react/alert-dialog")
    // Фокус старует на отмене — опасная кнопка не должна быть дефолтом.
    expect(component).toContain("initialFocus={cancelRef}")
  })
})
