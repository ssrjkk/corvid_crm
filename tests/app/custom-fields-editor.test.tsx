// @vitest-environment jsdom
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

vi.mock("@/lib/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })))
import { CustomFieldsEditor } from "@/components/custom-fields-editor"
import { resetTrpcMock, setQuery } from "../helpers/trpc-mock"

let root: Root
let host: HTMLDivElement
function Form() {
  const [values, setValues] = useState<Record<string, string>>({})
  return <><CustomFieldsEditor entityType="DEAL" values={values} onChange={setValues} /><output>{values.field ?? "empty"}</output></>
}

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  resetTrpcMock()
  setQuery("customFields.getAll", { data: { items: [{ id: "field", label: "Вариант", type: "SELECT", options: ["none", "value:none", "Дом"] }], total: 1, offset: 0, limit: 50 } })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root.render(<Form />) })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

async function choose(label: string) {
  const trigger = host.querySelector<HTMLButtonElement>('[role="combobox"]')!
  expect(trigger).toBeTruthy()
  await act(async () => trigger.click())
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent === label)
  expect(option, label).toBeTruthy()
  await act(async () => option!.click())
}

it("значение none не совпадает со служебным пунктом пустого поля", async () => {
  await choose("none")
  expect(host.querySelector("output")?.textContent).toBe("none")
  await choose("Не указано")
  expect(host.querySelector("output")?.textContent).toBe("")
})

it("кодирование вариантов не изменяет пользовательскую строку", async () => {
  await choose("value:none")
  expect(host.querySelector("output")?.textContent).toBe("value:none")
  await choose("Дом")
  expect(host.querySelector("output")?.textContent).toBe("Дом")
})
