import type { ComponentType, MouseEvent, ReactNode } from "react"

import { BookIcon } from "@phosphor-icons/react"

import { cn } from "cn"

/** The canonical app bar: a dense, full-width strip on the background tone
 * with one border line below, sticky by default. Brand left, navigation
 * after it, the account cluster at the right edge. Every app renders the
 * same bar — only the brand, the nav items, and the right-cluster contents
 * differ. Router-backed apps use RouterTopBar (router-top-bar.tsx), which
 * renders the identical bar with NavLink items. */
export const topBarClasses =
  "flex h-11 shrink-0 items-center gap-4 border-b bg-background px-4"

/** Canonical nav-item styling, shared by both bar variants so they render
 * identically: the original bouncer bar's sizing — text-xs font-medium on
 * px-2.5 py-1.5 — is the family default. Nav links keep the browser's
 * native focus-visible ring. */
export const navLinkClasses =
  "rounded-md px-2.5 py-1.5 text-xs font-medium text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground"

export const navLinkActiveClasses = "bg-muted text-foreground"

/** Canonical brand-slot styling: the app passes its logo + product name
 * inside a link carrying these classes. */
export const brandClasses =
  "flex shrink-0 items-center gap-2 text-sm font-semibold tracking-tight text-foreground no-underline"

export function navItemClasses(hasIcon: boolean, active: boolean | undefined) {
  return cn(
    navLinkClasses,
    hasIcon && "flex items-center gap-1.5",
    active && navLinkActiveClasses,
  )
}

export interface TopBarNavItem {
  label: string
  icon?: ComponentType<{ className?: string; "aria-hidden"?: boolean }>
  /** Destination, rendered as an anchor. Pass `onClick` to intercept for
   * client-side routing; react-router apps should use RouterTopBar's
   * `to` items instead, which own the active state. */
  href?: string
  onClick?: (event: MouseEvent) => void
  active?: boolean
  target?: string
  rel?: string
}

export interface TopBarProps {
  /** Brand slot: logo + product name, canonically styled with
   * `brandClasses`. */
  brand: ReactNode
  navItems?: TopBarNavItem[]
  /** App action(s) belonging to the navigation cluster (e.g. a primary
   * "create" action), rendered immediately after the nav items. */
  actions?: ReactNode
  /** Far-right cluster: docs link (DocsLink), shortcuts, account menu
   * (UserMenu). */
  right?: ReactNode
  /** Default true: the bar pins to the top of the scrolling page. */
  sticky?: boolean
}

/** The shared bar geometry. `nav` is the pre-rendered nav content; the two
 * public bars (TopBar, RouterTopBar) differ only in how they build it. */
export function TopBarFrame({
  brand,
  nav,
  actions,
  right,
  sticky = true,
}: {
  brand: ReactNode
  nav?: ReactNode
  actions?: ReactNode
  right?: ReactNode
  sticky?: boolean
}) {
  return (
    <header className={cn(topBarClasses, sticky && "sticky top-0 z-10")}>
      {brand}
      {nav || actions ? (
        <nav aria-label="Main" className="flex items-center gap-1">
          {nav}
          {actions}
        </nav>
      ) : null}
      <div className="ml-auto flex shrink-0 items-center gap-2">{right}</div>
    </header>
  )
}

/** The router-free app bar: nav items render as anchors (with `onClick`
 * for client-side interception) or buttons. */
export function TopBar({
  brand,
  navItems = [],
  actions,
  right,
  sticky,
}: TopBarProps) {
  return (
    <TopBarFrame
      brand={brand}
      actions={actions}
      right={right}
      sticky={sticky}
      nav={navItems.map((item) => {
        const classes = navItemClasses(Boolean(item.icon), item.active)
        const icon = item.icon ? (
          <item.icon aria-hidden className="size-3.5" />
        ) : null
        const current = item.active ? "page" : undefined
        if (item.href === undefined) {
          return (
            <button
              key={item.label}
              type="button"
              onClick={item.onClick}
              aria-current={current}
              className={classes}
            >
              {icon}
              {item.label}
            </button>
          )
        }
        return (
          <a
            key={item.label}
            href={item.href}
            onClick={item.onClick}
            target={item.target}
            rel={item.rel}
            aria-current={current}
            className={classes}
          >
            {icon}
            {item.label}
          </a>
        )
      })}
    />
  )
}

/** The canonical docs link for the bar's right cluster: an icon button —
 * the BookIcon glyph in a size-7 target — whose accessible name is the
 * `label` (carried by title and aria-label; the docs affordance is an icon
 * in every app, never visible text). Same-site docs use a plain href;
 * separately hosted docs add target/rel. */
export function DocsLink({
  href,
  label = "User guide",
  target,
  rel,
}: {
  href: string
  label?: string
  target?: string
  rel?: string
}) {
  return (
    <a
      href={href}
      target={target}
      rel={rel}
      title={label}
      aria-label={label}
      className="flex size-7 items-center justify-center rounded-md text-muted-foreground no-underline transition-colors hover:bg-muted hover:text-foreground"
    >
      <BookIcon aria-hidden className="size-4" />
    </a>
  )
}
