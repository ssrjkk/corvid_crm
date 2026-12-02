"use client"

import { useEffect } from "react"

/**
 * Последний рубеж: краш самого root-layout (когда error.tsx бессилен).
 * Полностью заменяет <html>, поэтому разметка минимальна и самодостаточна.
 * `retry`, а не `reset`: Next 16 оставляет `reset` для перерисовки без
 * перезапроса, а кнопка обещает именно повтор.
 */
export default function GlobalError({
  error,
  retry,
}: {
  error: unknown
  retry: () => void
}) {
  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <html lang="ru" suppressHydrationWarning>
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "system-ui, sans-serif",
          background: "oklch(0.145 0 0)",
          color: "oklch(0.985 0 0)",
        }}
      >
        <div style={{ textAlign: "center", padding: "24px" }}>
          <h1 style={{ fontSize: "20px", fontWeight: 600, margin: "0 0 8px" }}>
            Что-то сломалось
          </h1>
          <p style={{ fontSize: "14px", opacity: 0.7, margin: "0 0 16px" }}>
            Критическая ошибка приложения.
          </p>
          <button
            onClick={retry}
            style={{
              padding: "8px 16px",
              borderRadius: 8,
              border: "none",
              background: "oklch(0.74 0.075 210)",
              color: "oklch(0.18 0.015 260)",
              cursor: "pointer",
              fontSize: "14px",
            }}
          >
            Попробовать снова
          </button>
        </div>
      </body>
    </html>
  )
}
