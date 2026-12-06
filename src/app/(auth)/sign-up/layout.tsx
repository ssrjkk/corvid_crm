import type { Metadata } from "next"

/** Вкладка страницы входа: дефолтный заголовок лендинга здесь только мешает — открытых вкладок «Corvid» две, а разница между ними не видна. */
export const metadata: Metadata = { title: "Регистрация" }

// Макет нужен ради `metadata`, а Next требует у layout и default-экспорт:
// обёртка без разметки, DOM страницы остаётся тем же, что и до неё.
export default function SectionLayout({ children }: { children: React.ReactNode }) {
  return children
}
