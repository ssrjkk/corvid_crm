import type { Metadata } from "next"
import { tabTitle } from "@/lib/nav"

/** Вкладка «Доска задач»: самый длинный префикс из `navGroups`, иначе доска наследовала бы «Задачи». */
export const metadata: Metadata = { title: tabTitle("/tasks/board") }

// Макет нужен ради `metadata`, а Next требует у layout и default-экспорт:
// обёртка без разметки, DOM разделов остаётся тем же, что и до неё.
//
// `tabTitle`, а не `navTitle`: этот раздел лежит ниже макета «Задач», который
// уже задал свой заголовок строкой — шаблон из корневого макета до сюда не
// доходит, и бренд пришлось бы дописывать руками.
export default function SectionLayout({ children }: { children: React.ReactNode }) {
  return children
}
