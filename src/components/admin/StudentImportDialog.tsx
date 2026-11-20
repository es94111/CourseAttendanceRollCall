"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { localizeServerMessage } from "@/lib/api-error-messages"

export function StudentImportDialog({ courseId }: { courseId?: string }) {
  const router = useRouter()
  const { locale, t, apiErrorMessage } = usePreferences()
  const [result, setResult] = useState<{
    successCount: number
    skipCount: number
    errors: Array<{ row: number; reason: string }>
  } | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [error, setError] = useState("")
  const [isPending, startTransition] = useTransition()

  async function upload() {
    setError("")
    setResult(null)
    if (!file) {
      setError(t("請選擇 CSV 檔案", "Please choose a CSV file"))
      return
    }
    const formData = new FormData()
    formData.set("file", file)
    if (courseId) formData.set("courseId", courseId)
    setIsUploading(true)
    try {
      const response = await fetch("/api/students/import", { method: "POST", body: formData })
      const body = await response.json()
      if (!response.ok) {
        setError(apiErrorMessage(body, "匯入失敗", "Import failed"))
        return
      }
      setResult(body)
      startTransition(() => router.refresh())
    } finally {
      setIsUploading(false)
    }
  }

  return (
    <section className="panel roster-tool-card">
      <div className="panel-header">
        <div>
          <p className="section-kicker">{t("批次處理", "Bulk")}</p>
          <h2>{t("CSV 匯入學生", "Import students from CSV")}</h2>
          <p>
            {t(
              "適合一次加入整班名單，重複資料會自動略過。",
              "Add a whole class at once. Duplicate rows are skipped automatically."
            )}
          </p>
        </div>
      </div>
      <label className="file-drop" htmlFor={`student-csv-${courseId ?? "all"}`}>
        <span className="file-drop-icon" aria-hidden>
          CSV
        </span>
        <span>
          <strong>{file ? file.name : t("選擇 CSV 檔案", "Choose a CSV file")}</strong>
          <small>
            {t(
              "必須包含「姓名」；未填 Google Email 的學生於同課程姓名唯一時可自動綁定，若同名需由管理員補齊 Google Email 後才能簽到",
              "A “姓名” (name) column is required. Students without a Google email can be linked automatically when their name is unique in the course; students with duplicate names need an administrator to add their Google email before they can check in"
            )}
          </small>
        </span>
        <input
          id={`student-csv-${courseId ?? "all"}`}
          type="file"
          accept=".csv,text/csv"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
      </label>
      <button
        className="btn roster-tool-action"
        type="button"
        disabled={isUploading || isPending || !file}
        onClick={upload}
      >
        {isUploading || isPending ? t("匯入中…", "Importing…") : t("開始匯入", "Start import")}
      </button>
      {error && (
        <p className="inline-feedback error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="import-result">
          <div className="flex gap-2 flex-wrap">
            <span className="badge success">
              {t(`成功 ${result.successCount}`, `Imported ${result.successCount}`)}
            </span>
            <span className="badge muted">
              {t(`略過 ${result.skipCount}`, `Skipped ${result.skipCount}`)}
            </span>
          </div>
          {result.errors.length > 0 ? (
            <table>
              <thead>
                <tr>
                  <th>{t("列號", "Row")}</th>
                  <th>{t("原因", "Reason")}</th>
                </tr>
              </thead>
              <tbody>
                {result.errors.map((item) => (
                  <tr key={`${item.row}-${item.reason}`}>
                    <td>{item.row}</td>
                    <td>
                      {localizeServerMessage(item.reason, locale, {
                        zh: item.reason,
                        en: item.reason
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="inline-feedback success">
              {t("所有資料列皆已成功匯入。", "All rows were imported successfully.")}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
