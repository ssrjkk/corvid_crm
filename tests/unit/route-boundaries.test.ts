import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"

/**
 * Гейт волны 3 (#184): границы маршрутов детальных страниц.
 *
 * Что именно ломается без этого гейта: `loading.tsx` — единственный фолбэк, который
 * Next пре-фетчит, поэтому при переходе из списка он показывается мгновенно. Если в
 * одном сегменте `[id]` его убрать, навигация на эту карточку сначала отдаст пустой
 * экран, а скелет из `isPending` появится только после гидрации — ровно та разница,
 * которую глазами не поймать на быстром локальном билде. Аналогично `reset` вместо
 * `retry` в error.tsx: кнопка «Попробовать снова» остаётся на экране и перерисовывает
 * тот же упавший запрос — обещание сильнее действия.
 *
 * Гейт статический, потому что свойства механические (файл есть / импортирует
 * DetailSkeleton / кнопка привязана к retry). Живое поведение фолбэка меряется в
 * браузере — e2e/crm.spec.ts «пока сделка не приехала — скелет карточки».
 *
 * Позитивные контролы обязательны: пустый список сегментов неотличим от сломавшегося
 * обхода, а `onClick={retry}` в трёх файлах — от нуля найденных границ.
 */

const APP = path.join(process.cwd(), "src", "app")
const DASH = path.join(APP, "(dashboard)")
const read = (file: string) => fs.readFileSync(file, "utf8")

/** Сегменты вида `src/app/(dashboard)/deals/[id]` — папки, где маршрут параметризован. */
function dynamicSegments(dir: string): { segment: string; folder: string }[] {
  const out: { segment: string; folder: string }[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const full = path.join(dir, entry.name)
    if (entry.name.startsWith("[")) out.push({ segment: full.replace(DASH + path.sep, "").replace(/\\/g, "/"), folder: full })
    out.push(...dynamicSegments(full))
  }
  return out
}

const segments = dynamicSegments(DASH)
const withDetail = segments.filter((s) =>
  fs.readdirSync(s.folder).some((f) => f.endsWith("-detail.tsx")),
)

describe("границы детальных маршрутов", () => {
  it("обход видит параметризованные сегменты (позитивный контроль)", () => {
    // Пять карточек волны 3 плюс `[id]`-сегменты без detail-компонента. Меньше пяти
    // значит, что обход сломался, а не что страницы исчезли.
    expect(segments.length).toBeGreaterThanOrEqual(5)
    expect(withDetail.map((s) => s.segment).sort()).toEqual([
      "companies/[id]",
      "contacts/[id]",
      "deals/[id]",
      "invoices/[id]",
      "projects/[id]",
    ])
  })

  it.each(withDetail.map((s) => [s.segment, s.folder] as const))(
    "%s: loading.tsx рендерит тот же скелет, что Suspense и isPending",
    (_segment, folder) => {
      const loading = path.join(folder, "loading.tsx")
      expect(fs.existsSync(loading), "нет loading.tsx — навигация даст пустой экран").toBe(true)
      const loadingSrc = read(loading)
      const pageSrc = read(path.join(folder, "page.tsx"))
      expect(loadingSrc, "loading.tsx не использует DetailSkeleton").toContain("DetailSkeleton")
      // Три границы — одна разметка и одна подпись, иначе состояние «прыгает» текстом.
      const caption = (src: string) => src.match(/<DetailSkeleton caption="([^"]+)"/)?.[1]
      const detailFile = fs.readdirSync(folder).find((f) => f.endsWith("-detail.tsx"))!
      const detailSrc = read(path.join(folder, detailFile))
      const captions = [caption(loadingSrc), caption(pageSrc), caption(detailSrc)]
      expect(captions[0], "у loading.tsx нет caption — фолбэк не объявляет, что грузится").toBeTruthy()
      expect(captions, "подписи загрузки в loading.tsx, page.tsx и детали различаются").toEqual([
        captions[0],
        captions[0],
        captions[0],
      ])
      expect(captions[0]!, "caption обязан звучать как «Загружается …», а не как констатация").toMatch(
        /^Загружается \S+$/,
      )
    },
  )

  it.each(withDetail.map((s) => [s.segment, s.folder] as const))(
    "%s: из isPending-ветки убран текстовый фолбэк",
    (_segment, folder) => {
      const detailFile = fs.readdirSync(folder).find((f) => f.endsWith("-detail.tsx"))!
      const src = read(path.join(folder, detailFile))
      // Флаг может называться isPending или isLoading — важно, что ветка загрузки это
      // флаг, а не «данных нет»: иначе пустой ответ рендерится как удалённая запись.
      expect(
        src,
        "деталь не охраняет скелет флагом загрузки",
      ).toMatch(/if \((?:isPending|isLoading)\) \{\s*\n\s*return <DetailSkeleton/)
      // «Загрузка сделки…» остаётся на экране строкой, сдвигает макет и не говорит,
      // что вернётся; скелет повторяет сетку карточки и сдвигает её на ноль.
      expect(src, "в детали остался текстовый фолбэк «Загрузка…»").not.toMatch(/Загрузка /)
      expect(src).not.toMatch(/>Загрузка[^<]*</)
    },
  )

  it("все три границы ошибок перезапрашивают, а не перерисовывают", () => {
    const boundaries = ["error.tsx", "global-error.tsx", path.join("(dashboard)", "error.tsx")]
      .map((f) => path.join(APP, f))
      .filter((f) => fs.existsSync(f))
    // Позитивный контроль: без этого `filter` тихонько даёт [] на переименованном layout.
    expect(boundaries.length, "найдено меньше трёх error-границ").toBe(3)
    for (const file of boundaries) {
      const src = read(file)
      expect(src, `${path.basename(file)} не принимает retry из Next 16`).toContain("retry: () => void")
      expect(src, `${path.basename(file)}: «Попробовать снова» не привязан к retry`).toContain(
        "onClick={retry}",
      )
      expect(src, `${path.basename(file)} зовёт reset — кнопка не перезапрашивает данные`).not.toContain(
        "onClick={reset}",
      )
    }
  })

  it("граница группы называет раздел по карте навигации", () => {
    const src = read(path.join(DASH, "error.tsx"))
    expect(src, "граница (dashboard) не берёт раздел из карты — значит, название угадывается").toContain(
      "sectionLabelFor",
    )
    expect(src).toContain("usePathname")
  })
})
