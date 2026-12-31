"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { PreferenceControls } from "@/components/shared/PreferenceControls"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { SecureSignOutButton } from "@/components/shared/SecureSignOutButton"
import { type Locale, type LocalizedText, localized } from "@/lib/i18n"

type IconName =
  | "home"
  | "book"
  | "students"
  | "users"
  | "shield"
  | "mail"
  | "history"
  | "archive"
  | "cloud"
  | "alert"

interface NavItem {
  href: string
  label: LocalizedText
  description: LocalizedText
  icon: IconName
  relatedPrefixes?: string[]
  excludePrefixes?: string[]
  /** 僅管理員可見（系統管理功能）；一般使用者只會看到未標記的項目。 */
  adminOnly?: boolean
}

const WORK_ITEMS: NavItem[] = [
  {
    href: "/dashboard",
    label: { zh: "工作總覽", en: "Overview" },
    description: { zh: "今天的課程與點名", en: "Today's courses and roll calls" },
    icon: "home"
  },
  {
    href: "/courses",
    label: { zh: "課程與點名", en: "Courses & roll call" },
    description: { zh: "課程、QR Code、統計", en: "Courses, QR codes, statistics" },
    icon: "book",
    relatedPrefixes: ["/sessions", "/statistics"],
    excludePrefixes: ["/courses/archived"]
  },
  {
    href: "/students",
    label: { zh: "學生名冊", en: "Student roster" },
    description: { zh: "學生資料與課程歸屬", en: "Student records and enrollments" },
    icon: "students"
  }
]

const ADMIN_ITEMS: NavItem[] = [
  {
    href: "/users",
    adminOnly: true,
    label: { zh: "使用者權限", en: "User permissions" },
    description: { zh: "管理角色與存取權", en: "Manage roles and access" },
    icon: "users"
  },
  {
    href: "/connection-access",
    adminOnly: true,
    label: { zh: "連線限制", en: "Connection rules" },
    description: { zh: "國家、IP 與 ASN", en: "Country, IP and ASN" },
    icon: "shield"
  },
  {
    href: "/allowed-email-domains",
    adminOnly: true,
    label: { zh: "登入網域", en: "Sign-in domains" },
    description: { zh: "Google 帳號範圍", en: "Allowed Google accounts" },
    icon: "mail"
  },
  {
    href: "/audit-logs",
    adminOnly: true,
    label: { zh: "稽核日誌", en: "Audit logs" },
    description: { zh: "系統操作紀錄", en: "System activity history" },
    icon: "history"
  },
  {
    href: "/error-logs",
    adminOnly: true,
    label: { zh: "錯誤紀錄", en: "Error logs" },
    description: { zh: "學生與系統錯誤代碼", en: "Student and system error codes" },
    icon: "alert"
  },
  {
    href: "/ragic",
    adminOnly: true,
    label: { zh: "Ragic 同步", en: "Ragic sync" },
    description: { zh: "出缺席副本與重試", en: "Attendance copies and retries" },
    icon: "cloud"
  },
  {
    href: "/courses/archived",
    label: { zh: "封存課程", en: "Archived courses" },
    description: { zh: "唯讀歷史課程", en: "Read-only past courses" },
    icon: "archive"
  }
]

export function AdminNavigation({
  displayName,
  email,
  isAdmin
}: {
  displayName: string
  email: string | null
  isAdmin: boolean
}) {
  const adminItems = ADMIN_ITEMS.filter((item) => isAdmin || !item.adminOnly)
  const pathname = usePathname()
  const { locale, t } = usePreferences()
  const initial = displayName.trim().slice(0, 1).toUpperCase() || t("管", "A")

  return (
    <aside className="admin-sidebar">
      <div className="admin-sidebar-inner">
        <Link
          href="/dashboard"
          className="admin-brand"
          aria-label={t("課程點名管理後台首頁", "Roll call admin home")}
        >
          <span className="admin-brand-mark" aria-hidden>
            <CheckIcon />
          </span>
          <span>
            <strong>{t("課程點名", "Roll Call")}</strong>
            <small>{t("管理後台", "Admin console")}</small>
          </span>
        </Link>

        <nav className="admin-nav" aria-label={t("管理員主要導覽", "Admin main navigation")}>
          <NavGroup
            label={t("日常工作", "Daily work")}
            items={WORK_ITEMS}
            pathname={pathname}
            locale={locale}
          />
          {adminItems.length > 0 && (
            <NavGroup
              label={t("系統管理", "System")}
              items={adminItems}
              pathname={pathname}
              locale={locale}
            />
          )}
        </nav>

        <div className="admin-sidebar-footer">
          <PreferenceControls variant="sidebar" className="admin-preferences" />
          <div className="admin-profile">
            <span className="admin-avatar" aria-hidden>
              {initial}
            </span>
            <span className="admin-profile-copy">
              <strong>{displayName}</strong>
              <small>
                {email ??
                  (isAdmin ? t("管理員帳號", "Administrator account") : t("工作人員", "Staff"))}
              </small>
            </span>
            <SecureSignOutButton
              label={t("登出", "Sign out")}
              className="admin-signout"
              style={undefined}
            />
          </div>
        </div>
      </div>
    </aside>
  )
}

function NavGroup({
  label,
  items,
  pathname,
  locale
}: {
  label: string
  items: NavItem[]
  pathname: string
  locale: Locale
}) {
  return (
    <div className="admin-nav-group">
      <p className="admin-nav-label">{label}</p>
      <div className="admin-nav-items">
        {items.map((item) => {
          const isExcluded = item.excludePrefixes?.some((prefix) => pathname.startsWith(prefix))
          const isActive =
            !isExcluded &&
            (pathname === item.href ||
              (item.href !== "/dashboard" && pathname.startsWith(`${item.href}/`)) ||
              item.relatedPrefixes?.some((prefix) => pathname.startsWith(prefix)))
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`admin-nav-link ${isActive ? "active" : ""}`}
              aria-current={isActive ? "page" : undefined}
            >
              <span className="admin-nav-icon" aria-hidden>
                <NavIcon name={item.icon} />
              </span>
              <span>
                <strong>{localized(item.label, locale)}</strong>
                <small>{localized(item.description, locale)}</small>
              </span>
            </Link>
          )
        })}
      </div>
    </div>
  )
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden>
      <path d="m5 12 4 4L19 6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function NavIcon({ name }: { name: IconName }) {
  const common = {
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const
  }

  if (name === "home") {
    return (
      <svg {...common} aria-hidden>
        <path d="m3 11 9-8 9 8" />
        <path d="M5 10v10h14V10M9 20v-6h6v6" />
      </svg>
    )
  }
  if (name === "book") {
    return (
      <svg {...common} aria-hidden>
        <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H11v16H6.5A2.5 2.5 0 0 0 4 21.5z" />
        <path d="M20 5.5A2.5 2.5 0 0 0 17.5 3H13v16h4.5a2.5 2.5 0 0 1 2.5 2.5z" />
      </svg>
    )
  }
  if (name === "students" || name === "users") {
    return (
      <svg {...common} aria-hidden>
        <circle cx="9" cy="8" r="3" />
        <path d="M3.5 20a5.5 5.5 0 0 1 11 0" />
        <path d="M16 5.5a3 3 0 0 1 0 5.5M17 14.5a5 5 0 0 1 3.5 4.8" />
      </svg>
    )
  }
  if (name === "shield") {
    return (
      <svg {...common} aria-hidden>
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        <path d="m9 12 2 2 4-4" />
      </svg>
    )
  }
  if (name === "mail") {
    return (
      <svg {...common} aria-hidden>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="m3 7 9 6 9-6" />
      </svg>
    )
  }
  if (name === "history") {
    return (
      <svg {...common} aria-hidden>
        <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
        <path d="M3 3v5h5M12 7v5l3 2" />
      </svg>
    )
  }
  if (name === "cloud") {
    return (
      <svg {...common} aria-hidden>
        <path d="M7.5 18.5h9a4.5 4.5 0 0 0 .7-8.95A5.5 5.5 0 0 0 6.7 11.2 3.7 3.7 0 0 0 7.5 18.5Z" />
        <path d="M12 9v6M9.5 12.5 12 15l2.5-2.5" />
      </svg>
    )
  }
  if (name === "alert") {
    return (
      <svg {...common} aria-hidden>
        <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <path d="M12 9v4M12 17h.01" />
      </svg>
    )
  }
  return (
    <svg {...common} aria-hidden>
      <path d="M3 6h18M5 6l1 15h12l1-15M9 10h6M8 3h8l1 3H7z" />
    </svg>
  )
}
