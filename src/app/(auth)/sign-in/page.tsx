"use client"

import { useState } from "react"
import { authClient } from "@/lib/auth-client"
import { trpc } from "@/lib/trpc/client"
import { ruAuthError } from "@/lib/auth-errors"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { BrandMark } from "@/components/layout/brand"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

export default function SignInPage() {
  const router = useRouter()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [loading, setLoading] = useState(false)
  // Публичной регистрации нет; ссылка нужна только на самом первом запуске.
  // Ошибка проверки не должна выглядеть как «регистрация закрыта»: это разные
  // состояния, и второе врёт о причине.
  const { data: onboarding, isError: onboardingFailed, refetch: retryOnboarding } =
    trpc.onboarding.status.useQuery()

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    await authClient.signIn.email(
      { email, password },
      {
        onSuccess: () => router.push("/dashboard"),
        onError: (ctx) => {
          console.error("[auth]", ctx.error.code, ctx.error.message)
          toast.error(ruAuthError(ctx.error))
          setLoading(false)
        },
      }
    )
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <form onSubmit={handleSubmit} className="w-full max-w-sm space-y-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <BrandMark size={72} />
          <div className="space-y-2">
            <h1 className="text-2xl font-bold">Вход</h1>
            <p className="text-muted-foreground">Войдите в свой аккаунт</p>
          </div>
        </div>
        <Input
          type="email"
          placeholder="Email"
          aria-label="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <Input
          type="password"
          placeholder="Пароль"
          aria-label="Пароль"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <Button type="submit" className="w-full" disabled={loading}>
          {loading ? "Вход..." : "Войти"}
        </Button>
        {onboardingFailed ? (
          <p className="text-center text-sm text-destructive">
            Не удалось проверить состояние установки.{" "}
            <button type="button" className="underline" onClick={() => retryOnboarding()}>
              Повторить
            </button>
          </p>
        ) : onboarding?.needsSetup ? (
          <p className="text-center text-sm text-muted-foreground">
            Первый запуск?{" "}
            <Link href="/sign-up" className="underline">
              Создать администратора
            </Link>
          </p>
        ) : (
          <p className="text-center text-sm text-muted-foreground">
            Аккаунты сотрудников создаёт администратор в «Настройках».
          </p>
        )}
      </form>
    </main>
  )
}
