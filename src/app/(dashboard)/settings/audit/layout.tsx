import type { Metadata } from "next"
import { TAB_SUFFIX } from "@/lib/nav"

/** Вкладка журнала: раздел живёт под «Настройками», но называется иначе. */
export const metadata: Metadata = { title: "Журнал действий" + TAB_SUFFIX }

// Макет нужен ради `metadata`, а Next требует у layout и default-экспорт:
// обёртка без разметки, DOM раздела остаётся тем же, что и до неё.
export default function SectionLayout({ children }: { children: React.ReactNode }) {
  return children
}
