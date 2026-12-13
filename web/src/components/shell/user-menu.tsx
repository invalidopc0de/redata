import type { ReactNode } from "react"

import { CaretDownIcon } from "@phosphor-icons/react"

import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "cn"

/** Two-letter initials from a display name, falling back to "?" for empty
 * names. Shared so every app's avatar chip reads the same. */
export function initialsOf(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => word[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "?"
  )
}

const triggerClasses =
  "flex h-[30px] cursor-pointer items-center gap-1.5 rounded-md py-0 pr-1.5 pl-1 text-xs font-medium text-foreground outline-none transition-colors hover:bg-muted aria-expanded:bg-muted"

export interface UserMenuProps {
  /** Display name shown on the chip and in the menu label. */
  name: string
  /** Secondary identity line (email, subject) under the name in the menu. */
  sublabel?: string
  /** Optional chip rendered on the trigger next to the name (e.g. a role
   * badge). */
  badge?: ReactNode
  onSignOut: () => void
  signOutLabel?: string
  /** App-specific account actions (DropdownMenuItems), rendered between
   * the identity label and the sign-out item. */
  children?: ReactNode
  /** Renders a neutral placeholder chip while the session loads. */
  loading?: boolean
  className?: string
}

/** The canonical account menu: an identity chip (avatar + name + caret)
 * opening a dropdown with the signed-in identity, app-specific account
 * actions, and a destructive sign-out item. No accessible name on the
 * trigger: it is computed from the content so the visible text and the
 * name always agree (WCAG 2.5.3); the sr-only span supplies the menu
 * context the label would otherwise carry. */
export function UserMenu({
  name,
  sublabel,
  badge,
  onSignOut,
  signOutLabel = "Sign out",
  children,
  loading = false,
  className,
}: UserMenuProps) {
  if (loading) {
    return (
      <span className="flex h-[30px] items-center gap-2 rounded-md px-1.5 text-xs text-muted-foreground">
        <span className="size-5 rounded-full bg-muted" aria-hidden />
        …
      </span>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn(triggerClasses, className)}>
        <Avatar size="sm" aria-hidden className="size-[23px]">
          <AvatarFallback className="bg-primary text-[10px] font-semibold text-primary-foreground">
            {initialsOf(name)}
          </AvatarFallback>
        </Avatar>
        <span>{name}</span>
        {badge}
        <span className="sr-only">Account menu</span>
        <CaretDownIcon aria-hidden className="size-3 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            <span className="block text-foreground">{name}</span>
            {sublabel ? (
              <span className="block text-[11px] font-normal text-muted-foreground">
                {sublabel}
              </span>
            ) : null}
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        {children ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>{children}</DropdownMenuGroup>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem variant="destructive" onClick={onSignOut}>
            {signOutLabel}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
