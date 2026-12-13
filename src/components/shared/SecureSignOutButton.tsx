"use client"

import { useState } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"

export function SecureSignOutButton({
  label,
  className = "btn secondary",
  returnTo = "/login",
  style
}: {
  label?: string
  className?: string
  returnTo?: string
  style?: React.CSSProperties
}) {
  const [isSigningOut, setIsSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState(false)
  const { t } = usePreferences()

  async function secureSignOut() {
    setIsSigningOut(true)
    setSignOutError(false)
    const target = resolveSameOriginTarget(returnTo)
    // 登出請求失敗（非 ok 或網路異常）時不要跳轉（C 觀察）：伺服器端
    // session 可能還在，跳轉到登入頁會讓使用者誤以為已登出，實際上
    // 下次進站仍是登入狀態。留在原頁顯示錯誤，讓使用者重試。
    // localStorage／sessionStorage 必須等伺服器端登出成功後再清（C L3）：
    // 先清再登出失敗時，本機狀態已被清空、伺服器端 session 卻還在，
    // 使用者以為已登出而離開裝置，下一位使用者仍可用殘留 session 進站。
    let response: Response | null = null
    try {
      response = await fetch("/api/auth/secure-signout", { method: "POST" })
    } catch {
      response = null
    }
    if (!response?.ok) {
      setSignOutError(true)
      setIsSigningOut(false)
      return
    }
    try {
      window.localStorage.clear()
      window.sessionStorage.clear()
    } catch {
      // Storage may be blocked in some private browsing contexts.
    }
    window.location.assign(target)
  }

  return (
    <>
      <button
        className={className}
        type="button"
        disabled={isSigningOut}
        onClick={secureSignOut}
        style={style}
      >
        {isSigningOut ? t("登出中", "Signing out") : (label ?? t("安全登出", "Secure sign-out"))}
      </button>
      {signOutError && (
        <p className="status-card error" style={{ margin: "8px 0 0" }} role="alert">
          {t(
            "登出失敗，請檢查網路後再試一次。",
            "Sign-out failed. Check your connection and try again."
          )}
        </p>
      )}
    </>
  )
}

function resolveSameOriginTarget(returnTo: string): string {
  const origin = window.location.origin
  const fallback = `${origin}/login`
  if (!returnTo.startsWith("/") || returnTo.startsWith("//")) return fallback
  try {
    const url = new URL(returnTo, origin)
    return url.origin === origin ? url.toString() : fallback
  } catch {
    return fallback
  }
}
