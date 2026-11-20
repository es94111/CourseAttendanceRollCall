"use client"

import { useState } from "react"
import { Dialog } from "@/components/shared/Dialog"
import { usePreferences } from "@/components/shared/PreferencesProvider"

export function ConfirmDialog({
  title,
  message,
  onConfirm,
  confirmText
}: {
  title: string
  message: string
  onConfirm: () => void
  confirmText?: string
}) {
  const [open, setOpen] = useState(false)
  const { t } = usePreferences()
  const confirmLabel = confirmText ?? t("確認", "Confirm")
  return (
    <>
      <button className="btn secondary" type="button" onClick={() => setOpen(true)}>
        {confirmLabel}
      </button>
      <Dialog title={title} open={open} onClose={() => setOpen(false)}>
        <p>{message}</p>
        <div className="toolbar dialog-actions">
          <button className="btn secondary" type="button" onClick={() => setOpen(false)}>
            {t("取消", "Cancel")}
          </button>
          <button
            className="btn"
            type="button"
            onClick={() => {
              setOpen(false)
              onConfirm()
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </Dialog>
    </>
  )
}
