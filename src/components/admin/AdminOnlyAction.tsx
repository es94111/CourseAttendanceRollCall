"use client"

import { usePreferences } from "@/components/shared/PreferencesProvider"

/**
 * 操作者具備該功能的權限、但這位學生超出其課程範圍時顯示：按鈕停用，並說明要找誰處理。
 * 只是畫面提示——實際的權限仍由 API 檢查，超出範圍時回傳 403。
 */
export function AdminOnlyAction({
  label,
  tone = "secondary"
}: {
  label: string
  tone?: "secondary" | "danger"
}) {
  const { t } = usePreferences()
  const hint = t("請由管理員處理", "Ask an administrator")
  return (
    <span>
      <button className={`btn ${tone}`} type="button" disabled title={hint}>
        {label}
      </button>
      <span className="table-secondary">{hint}</span>
    </span>
  )
}
