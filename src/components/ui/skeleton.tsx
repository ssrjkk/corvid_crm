import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * Единственная заглушка загрузки в Corvid. `motion-safe:` принципиальна:
 * prefers-reduced-motion обязан гасить пульсацию, а не полагаться на то, что
 * кто-то посмотрит на экран. `aria-hidden` прячет декорацию от экранных
 * читателей — иначе пустых div'ов озвучивают двадцать штук вместо одной строки.
 */
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden
      className={cn("motion-safe:animate-pulse rounded-md bg-muted", className)}
      {...props}
    />
  )
}

export { Skeleton }
