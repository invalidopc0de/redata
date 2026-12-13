import type { ComponentType } from "react"

import { NavLink } from "react-router"

import { cn } from "cn"

import {
  TopBarFrame,
  navItemClasses,
  type TopBarProps,
} from "./top-bar"

export interface RouterTopBarNavItem {
  label: string
  icon?: ComponentType<{ className?: string; "aria-hidden"?: boolean }>
  /** react-router path. NavLink owns the active state (aria-current
   * included); `end` matches the route exactly instead of by prefix. */
  to: string
  end?: boolean
}

export interface RouterTopBarProps extends Omit<TopBarProps, "navItems"> {
  navItems?: RouterTopBarNavItem[]
}

/** The app bar for react-router apps: identical geometry and styling to
 * TopBar, with nav items rendered as NavLinks so client-side navigation,
 * the active state, and aria-current come from the router. */
export function RouterTopBar({
  brand,
  navItems = [],
  actions,
  right,
  sticky,
}: RouterTopBarProps) {
  return (
    <TopBarFrame
      brand={brand}
      actions={actions}
      right={right}
      sticky={sticky}
      nav={navItems.map((item) => (
        <NavLink
          key={item.label}
          to={item.to}
          end={item.end}
          className={({ isActive }) =>
            cn(navItemClasses(Boolean(item.icon), isActive))
          }
        >
          {item.icon ? <item.icon aria-hidden className="size-3.5" /> : null}
          {item.label}
        </NavLink>
      ))}
    />
  )
}
