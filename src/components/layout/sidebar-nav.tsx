"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { navGroups } from "@/lib/nav"
import { cn } from "@/lib/utils"

function NavGroups({
  pathname,
  onNavigate,
}: {
  pathname: string | null
  onNavigate?: () => void
}) {
  return (
    <nav className="flex-1 overflow-y-auto px-3 pb-3">
      {navGroups.map((group) => (
        <div key={group.label}>
          <p className="px-3 pt-4 pb-1.5 text-xs font-medium uppercase tracking-wider text-sidebar-foreground/50">
            {group.label}
          </p>
          <div className="space-y-0.5">
            {group.items.map((item) => {
              const Icon = item.icon
              const isActive =
                pathname !== null &&
                (pathname === item.href || pathname.startsWith(item.href + "/"))
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors",
                    isActive
                      ? "bg-sidebar-primary text-sidebar-primary-foreground"
                      : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground"
                  )}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </Link>
              )
            })}
          </div>
        </div>
      ))}
    </nav>
  )
}

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname()
  return <NavGroups pathname={pathname} onNavigate={onNavigate} />
}

/**
 * Идентичный по разметке фолбэк для prerender-а: все пункты неактивны,
 * подсветка активного пункта применяется после гидрации — без сдвига макета.
 */
export function SidebarNavFallback() {
  return <NavGroups pathname={null} />
}
