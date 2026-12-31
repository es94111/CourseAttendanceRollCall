"use client"
import { useState } from "react"
import { usePreferences } from "@/components/shared/PreferencesProvider"
import { QRCodeRescanner } from "@/components/student/QRCodeRescanner"

export function EntryHelp() {
  const { t } = usePreferences()
  const [scan, setScan] = useState(false)
  return (
    <>
      <button type="button" className="btn secondary entry-scan" onClick={() => setScan(true)}>
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path d="M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M6 6h4v4H6zm8 0h4v4h-4zm-8 8h4v4H6zm8 0v4h4" />
        </svg>
        {t("掃描 QR Code", "Scan QR code")}
      </button>
      {scan && <QRCodeRescanner onClose={() => setScan(false)} />}
    </>
  )
}
export function EntryQuestions() {
  const { t } = usePreferences()
  const answers = [
    [
      t("要用哪個帳號登入？", "Which account should I use?"),
      t(
        "請用授課者指定的 Google 帳號，有多個帳號時請確認登入的信箱。",
        "Use the Google account registered for your class."
      )
    ],
    [
      t("QR Code 過期了怎麼辦？", "What if my code expired?"),
      t(
        "請掃描教室投影幕上最新的 QR Code。若已關閉，請聯絡授課者。",
        "Scan the latest code or contact the instructor if closed."
      )
    ],
    [
      t("怎麼確認簽到成功？", "How can I confirm a check-in?"),
      t("請確認簽到結果顯示準時或遲到。", "Look for an on-time or late confirmation.")
    ],
    [
      t("忘記簽到怎麼辦？", "What if I forgot to check in?"),
      t(
        "請提供日期和課名，請授課者核對後補登。",
        "Tell the instructor the date and course to request a correction."
      )
    ],
    [
      t("如何查看過去紀錄？", "Where is my history?"),
      t(
        "用相同帳號登入，前往「我的出席記錄」。",
        "Sign in with the same account to view My attendance."
      )
    ]
  ]
  return (
    <details className="entry-faq">
      <summary>{t("常見問題", "FAQ")}</summary>
      {answers.map(([q, a]) => (
        <details key={q}>
          <summary>{q}</summary>
          <p>{a}</p>
        </details>
      ))}
    </details>
  )
}
