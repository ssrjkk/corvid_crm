"use client"

import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { httpBatchLink } from "@trpc/client"
import { useState } from "react"
import { useRouter } from "next/navigation"
import { trpc } from "./client"
import superjson from "superjson"

function getBaseUrl() {
  if (typeof window !== "undefined") return ""
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`
  return `http://localhost:${process.env.PORT ?? 3000}`
}

export function TRPCProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const [queryClient] = useState(
    () =>
      new QueryClient({
        // V27 «Ресурсы»: по умолчанию staleTime=0 — каждый фокус окна (alt-tab)
        // перезапрашивал ВСЕ списки. 30 секунд держат данные свежими без болтовни;
        // мутации работают как раньше — они инвалидируют кэш явно (invalidate()),
        // а инвалидированные данные refetch'атся независимо от staleTime.
        defaultOptions: {
          queries: {
            staleTime: 30_000,
          },
        },
        queryCache: new QueryCache({
          // Сессия могла истечь или выйти в другой вкладке уже после того, как
          // `proxy` её проверил: API отвечает UNAUTHORIZED — вместо вечной
          // «Загрузки…» отправляем на вход. Это второй слой, а не граница.
          onError: (error) => {
            const code = (error as { data?: { code?: string } }).data?.code
            if (code === "UNAUTHORIZED" && typeof window !== "undefined") {
              router.push("/sign-in")
            }
          },
        }),
      })
  )
  const [trpcClient] = useState(() =>
    trpc.createClient({
      links: [
        httpBatchLink({
          url: `${getBaseUrl()}/api/trpc`,
          transformer: superjson,
        }),
      ],
    })
  )

  return (
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </trpc.Provider>
  )
}
