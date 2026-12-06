import type { Metadata } from "next"
import { navTitle } from "@/lib/nav"

/** Заголовок вкладки — из того же списка, что и пункт меню (`tests/unit/route-titles.test.ts` не даёт им разойтись). */
export const metadata: Metadata = { title: navTitle("/activities") }

// Макет нужен ради `metadata`, а Next требует у layout и default-экспорт:
// обёртка без разметки, DOM разделов остаётся тем же, что и до неё.
export default function SectionLayout({ children }: { children: React.ReactNode }) {
  return children
}
