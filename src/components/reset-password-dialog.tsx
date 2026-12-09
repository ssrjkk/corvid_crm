"use client"

import { useState } from "react"
import { KeyRound } from "lucide-react"
import { toast } from "sonner"
import { trpc } from "@/lib/trpc/client"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"

/**
 * Сброс пароля сотруднику (ADMIN). Старый пароль не запрашивается и нигде не
 * показывается: администратор задаёт новый, а все сессии сотрудника сервер
 * завершает — иначе вход со старым паролем остался бы живым до 7 дней.
 */
export function ResetPasswordDialog({
  userId,
  userName,
}: {
  userId: string
  userName: string
}) {
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState("")
  const utils = trpc.useUtils()

  const reset = trpc.users.resetPassword.useMutation({
    onSuccess: (result) => {
      setOpen(false)
      setPassword("")
      utils.users.list.invalidate()
      toast.success(
        `Пароль ${result.email} сброшен${
          result.sessionsRevoked ? `, сессий отозвано: ${result.sessionsRevoked}` : ""
        }`
      )
    },
    onError: (error) => toast.error(error.message),
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setPassword("")
      }}
    >
      <DialogTrigger
        render={
          <Button
            size="icon"
            variant="outline"
            aria-label={`Сбросить пароль «${userName}»`}
            disabled={reset.isPending}
          />
        }
      >
        <KeyRound className="h-4 w-4" />
      </DialogTrigger>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            reset.mutate({ id: userId, password })
          }}
        >
          <DialogHeader>
            <DialogTitle>Новый пароль</DialogTitle>
            <DialogDescription>
              Пароль для «{userName}». Все активные сессии сотрудника будут завершены —
              передайте новый пароль лично.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 py-4">
            <Label htmlFor={`reset-password-${userId}`}>Пароль</Label>
            <Input
              id={`reset-password-${userId}`}
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              required
            />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={reset.isPending || password.length < 8}>
              {reset.isPending ? "Сбрасываю…" : "Сбросить пароль"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
