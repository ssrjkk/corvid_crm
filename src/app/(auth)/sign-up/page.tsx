"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { trpc } from "@/lib/trpc/client"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { BrandMark } from "@/components/layout/brand"

/**
 * Мастер первого запуска (V39).
 *
 * Публичной регистрации больше нет: аккаунты сотрудников создаёт ADMIN
 * в Настройках. Здесь — единственное исключение: пока в базе нет ни одного
 * пользователя, можно создать первого администратора. Сервер проверяет это
 * внутри транзакции, поэтому обойти страницу и создать второго «первого»
 * администратора нельзя.
 */
export default function SignUpPage() {
  const router = useRouter()
  const utils = trpc.useUtils()
  const {
    data: status,
    isLoading,
    isError: statusFailed,
    refetch: retryStatus,
  } = trpc.onboarding.status.useQuery()
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [setupToken, setSetupToken] = useState("")

  const createAdmin = trpc.onboarding.createFirstAdmin.useMutation({
    onSuccess: () => {
      utils.onboarding.status.invalidate()
      toast.success("Администратор создан — войдите с этим email")
      router.push("/sign-in")
    },
    onError: (error) => {
      utils.onboarding.status.invalidate()
      toast.error(error.message)
    },
  })

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    if (password !== confirm) {
      toast.error("Пароли не совпадают")
      return
    }
    createAdmin.mutate({ name, email, password, setupToken: setupToken.trim() || undefined })
  }

  if (isLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <p className="text-sm text-muted-foreground">Проверяю состояние установки…</p>
      </main>
    )
  }

  // Сбой проверки — не «регистрация закрыта»: показываем причину и даём
  // повторить, иначе администратор на пустой базе решит, что установка сломана.
  if (statusFailed) {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <div className="w-full max-w-sm space-y-4 text-center">
          <div className="flex flex-col items-center gap-3">
            <BrandMark size={72} />
            <div className="space-y-2">
              <h1 className="text-2xl font-bold">Не удалось проверить установку</h1>
              <p className="text-muted-foreground">
                Сервер не ответил. Проверьте подключение и попробуйте ещё раз.
              </p>
            </div>
          </div>
          <Button className="w-full" onClick={() => retryStatus()}>
            Повторить
          </Button>
        </div>
      </main>
    )
  }

  if (!status?.needsSetup) {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <div className="w-full max-w-sm space-y-4 text-center">
          <div className="flex flex-col items-center gap-3">
            <BrandMark size={72} />
            <div className="space-y-2">
              <h1 className="text-2xl font-bold">Регистрация закрыта</h1>
              <p className="text-muted-foreground">
                Аккаунты сотрудников создаёт администратор в разделе «Настройки».
                Если вы уже зарегистрированы — войдите.
              </p>
            </div>
          </div>
          <Button asChild className="w-full">
            <Link href="/sign-in">Войти</Link>
          </Button>
        </div>
      </main>
    )
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <form onSubmit={handleSubmit} className="w-full max-w-sm space-y-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <BrandMark size={72} />
          <div className="space-y-2">
            <h1 className="text-2xl font-bold">Первый запуск</h1>
            <p className="text-muted-foreground">
              Создайте администратора CRM. Это единственная публичная регистрация —
              дальше аккаунты добавляются в Настройках.
            </p>
          </div>
        </div>
        <Input
          type="text"
          placeholder="Имя"
          aria-label="Имя"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="name"
          required
        />
        <Input
          type="email"
          placeholder="Email"
          aria-label="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
          required
        />
        <Input
          type="password"
          placeholder="Пароль (от 8 символов)"
          aria-label="Пароль"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          required
          minLength={8}
        />
        <Input
          type="password"
          placeholder="Повторите пароль"
          aria-label="Повторите пароль"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          autoComplete="new-password"
          required
          minLength={8}
        />
        {status.setupTokenRequired && (
          <div className="space-y-1">
            <Input
              type="password"
              placeholder="Код установки (SETUP_TOKEN)"
              aria-label="Код установки"
              value={setupToken}
              onChange={(e) => setSetupToken(e.target.value)}
              autoComplete="off"
              required
            />
            <p className="text-xs text-muted-foreground">
              Код задаётся переменной окружения SETUP_TOKEN на сервере.
            </p>
          </div>
        )}
        <Button type="submit" className="w-full" disabled={createAdmin.isPending}>
          {createAdmin.isPending ? "Создаю…" : "Создать администратора"}
        </Button>
        <p className="text-center text-sm text-muted-foreground">
          Уже есть аккаунт?{" "}
          <Link href="/sign-in" className="underline">
            Войти
          </Link>
        </p>
      </form>
    </main>
  )
}
