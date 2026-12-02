import { expect, type APIRequestContext } from "@playwright/test"

/** tRPC c superjson отвечает массивом пакетов: [{ result: { data: { json } } }]. */
export function unwrap(body: unknown): unknown {
  const entry = Array.isArray(body) ? body[0] : body
  return (entry as { result?: { data?: { json?: unknown } } })?.result?.data?.json
}

/**
 * Все строки списка (W4). `*.getAll` отдаёт страницу `{ items, total, limit,
 * offset }`, поэтому свипу нужно размотать страницы целиком: иначе запись,
 * уехавшая за первую страницу, никогда не удаляется, и следующий прогон
 * меряет чужие строки.
 */
export async function listAll<T>(
  request: APIRequestContext,
  proc: string,
  take = 200,
): Promise<T[]> {
  const rows: T[] = []
  for (let skip = 0; ; skip += take) {
    const input = encodeURIComponent(JSON.stringify({ json: { take, skip } }))
    const res = await request.get(`/api/trpc/${proc}?input=${input}`)
    expect(res.ok(), `${proc}: ${await res.text()}`).toBe(true)
    const page = (unwrap(await res.json()) ?? {}) as { items?: T[]; total?: number }
    const items = page.items ?? []
    rows.push(...items)
    if (items.length === 0 || rows.length >= (page.total ?? rows.length)) return rows
  }
}
