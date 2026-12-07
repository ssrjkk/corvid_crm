"use client"

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { httpBatchLink } from "@trpc/client"
import { useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { trpc } from "./client"
import { decideMutationError } from "./mutation-error"
import superjson from "superjson"

function getBaseUrl() {
  if (typeof window !== "undefined") return ""
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`
  return `http://localhost:${process.env.PORT ?? 3000}`
}

/**
 * Клиент кэша целиком вынесен в функцию: проверка того, что сеть действительно
 * подключена (`tests/app/mutation-error-net.test.tsx`), иначе тестировала бы
 * копию настроек, а не то, что получает приложение.
 */
export function createTrpcQueryClient(navigate: (href: string) => void) {
  return new QueryClient({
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
          navigate("/sign-in")
        }
      },
    }),
    // Та же сеть для мутаций: отказ без локального `onError` не должен
    // выглядеть как успешное действие (src/lib/trpc/mutation-error.ts).
    mutationCache: new MutationCache({
      onError: (error, _variables, _context, mutation) => {
        const decision = decideMutationError(
          error,
          typeof (mutation.options as { onError?: unknown }).onError === "function",
        )
        if (decision.kind === "redirect") {
          navigate("/sign-in")
        } else if (decision.kind === "toast") {
          toast.error(decision.message)
        }
      },
    }),
  })
}

export function TRPCProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const [queryClient] = useState(() => createTrpcQueryClient((href) => router.push(href)))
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
