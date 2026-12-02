"use client"

import * as React from "react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"

/**
 * Единственная точка входа для удаления данных: без неё кнопка «Удалить»
 * срабатывает с одного клика (замер .evidence/corvid-ui/ui-probe3.json:
 * dialogAppeared=false, stillThere=false).
 *
 * subject — падежная форма существительного для вопроса («сделку», «счёт»),
 * name — имя записи: подтверждение должно отличать одну запись от другой.
 */
export function ConfirmDelete({
  subject,
  name,
  detail = "Действие необратимо.",
  onConfirm,
  isPending = false,
  ariaLabel,
  size = "sm",
  variant = "ghost",
  className,
  children,
}: {
  subject: string
  name?: string
  detail?: string
  onConfirm: () => void
  isPending?: boolean
  ariaLabel?: string
  size?: "sm" | "default" | "icon" | "icon-sm"
  variant?: "ghost" | "outline" | "destructive" | "secondary"
  className?: string
  children?: React.ReactNode
}) {
  const cancelRef = React.useRef<HTMLButtonElement>(null)

  return (
    <AlertDialog>
      <AlertDialogTrigger
        render={
          <Button
            size={size}
            variant={variant}
            disabled={isPending}
            aria-label={ariaLabel}
            className={
              variant === "ghost"
                ? `text-destructive hover:text-destructive ${className ?? ""}`
                : className
            }
          />
        }
      >
        {children}
      </AlertDialogTrigger>
      <AlertDialogContent initialFocus={cancelRef}>
        <AlertDialogHeader>
          <AlertDialogTitle>Удалить {subject}?</AlertDialogTitle>
          <AlertDialogDescription>
            {name ? `«${name}». ` : ""}
            {detail}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel render={<Button ref={cancelRef} variant="outline" />}>
            Отмена
          </AlertDialogCancel>
          <AlertDialogAction
            render={
              <Button
                variant="destructive"
                onClick={onConfirm}
                data-testid="confirm-delete-action"
              />
            }
          >
            Удалить
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
