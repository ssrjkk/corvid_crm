/** All scalar values already stored in the lead's bounded form metadata.
 * Mapped keys are not necessarily represented by the summary (aliases can
 * carry different values), so the disclosure must not drop those keys.
 */
export function LeadFormFields({ fields }: { fields: unknown }) {
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return null
  const entries = Object.entries(fields).filter(([, value]) =>
    value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean",
  )
  if (entries.length === 0) return null

  return (
    <details className="mt-2">
      <summary className="cursor-pointer font-medium text-foreground">
        Все поля формы ({entries.length})
      </summary>
      <dl className="mt-2 grid gap-2">
        {entries.map(([key, value]) => (
          <div key={key} className="min-w-0">
            <dt className="font-medium [overflow-wrap:anywhere]">{key}</dt>
            <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {value === null || value === "" ? "—" : String(value)}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  )
}
