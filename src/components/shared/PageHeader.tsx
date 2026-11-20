"use client"

import Link from "next/link"
import { usePreferences } from "@/components/shared/PreferencesProvider"

export function PageHeader({
  title,
  description,
  eyebrow,
  backHref,
  backLabel,
  children
}: {
  title: string
  description?: string
  eyebrow?: string
  backHref?: string
  backLabel?: string
  children?: React.ReactNode
}) {
  const { t } = usePreferences()
  return (
    <header className="page-header">
      <div className="page-header-copy">
        {backHref && (
          <Link href={backHref} className="page-back-link">
            <span aria-hidden>←</span>
            {backLabel ?? t("返回", "Back")}
          </Link>
        )}
        {eyebrow && <p className="page-eyebrow">{eyebrow}</p>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  )
}
