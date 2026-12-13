import type { ReactNode } from "react"

export interface PageHeaderProps {
  title: ReactNode
  description?: ReactNode
  /** Page-level actions (buttons, filters), rendered right-aligned. */
  actions?: ReactNode
}

/** The canonical page header: a title with an optional one-line description
 * and a right-aligned action cluster. Content padding belongs to the page
 * layout, not the header. */
export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h1 className="text-base font-semibold tracking-tight text-foreground">
          {title}
        </h1>
        {description ? (
          <p className="text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      ) : null}
    </div>
  )
}
