"use client"

import { useEffect, useRef, useState } from "react"

export function QRCodeRescanner({ onClose }: { onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [isStarting, setIsStarting] = useState(true)
  const [cameraError, setCameraError] = useState<string | null>(null)

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const targetVideo: HTMLVideoElement = video

    let isClosed = false
    let handledInvalidCode = false
    let controls: { stop: () => void } | null = null

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError("此瀏覽器無法開啟相機，請改用手機相機掃描授課老師顯示的 QR Code。")
        setIsStarting(false)
        return
      }

      try {
        const { BrowserQRCodeReader } = await import("@zxing/browser")
        if (isClosed) return

        const reader = new BrowserQRCodeReader()
        controls = await reader.decodeFromVideoDevice(
          undefined,
          targetVideo,
          (result, _error, scannerControls) => {
            if (!result || isClosed) return

            const scannedUrl = getCheckinPath(result.getText())
            if (!scannedUrl) {
              if (!handledInvalidCode) {
                handledInvalidCode = true
                setCameraError("這不是本系統的點名 QR Code，請對準授課老師目前顯示的 QR Code。")
              }
              return
            }

            isClosed = true
            scannerControls.stop()
            window.location.replace(scannedUrl)
          }
        )
        if (isClosed) controls.stop()
      } catch (error) {
        if (!isClosed) setCameraError(cameraErrorMessage(error))
      } finally {
        if (!isClosed) setIsStarting(false)
      }
    }

    void startCamera()

    return () => {
      isClosed = true
      controls?.stop()
      targetVideo.pause()
      targetVideo.srcObject = null
    }
  }, [])

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4">
      <section
        aria-labelledby="qr-rescanner-title"
        aria-modal="true"
        className="w-full max-w-md rounded-2xl bg-white p-4 shadow-2xl"
        role="dialog"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="qr-rescanner-title" className="m-0 text-lg font-semibold text-primary-900">
            掃描最新點名 QR Code
          </h2>
          <button
            aria-label="關閉相機掃描"
            className="btn secondary"
            onClick={onClose}
            style={{ minHeight: 40, padding: "8px 12px" }}
            type="button"
          >
            關閉
          </button>
        </div>

        <p className="text-muted" style={{ margin: "8px 0 12px", fontSize: "0.875rem" }}>
          將相機對準授課老師目前顯示的 QR Code，掃描成功後會自動更新點名頁。
        </p>

        <div className="overflow-hidden rounded-xl bg-black">
          <video
            ref={videoRef}
            aria-label="相機 QR Code 掃描畫面"
            autoPlay
            className="aspect-square w-full object-cover"
            muted
            playsInline
          />
        </div>

        {isStarting && (
          <p aria-live="polite" className="text-muted" style={{ margin: "12px 0 0" }}>
            正在啟動相機…
          </p>
        )}
        {cameraError && (
          <p aria-live="polite" className="status-card error" role="status">
            {cameraError}
          </p>
        )}
      </section>
    </div>
  )
}

function getCheckinPath(value: string) {
  try {
    const url = new URL(value)
    if (
      url.origin !== window.location.origin ||
      url.pathname !== "/checkin" ||
      !url.searchParams.get("sessionId") ||
      !url.searchParams.get("token")
    ) {
      return null
    }

    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return null
  }
}

function cameraErrorMessage(error: unknown) {
  const name =
    typeof error === "object" && error !== null && "name" in error ? String(error.name) : ""

  if (name === "NotAllowedError" || name === "SecurityError") {
    return "相機權限尚未開啟。請允許此網站使用相機，再點擊重新掃描。"
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "找不到可使用的相機，請改用手機相機掃描授課老師顯示的 QR Code。"
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "相機目前無法使用，請關閉其他使用相機的應用程式後再試。"
  }

  return "無法啟動相機。請確認使用 HTTPS 並允許相機權限，或改用手機相機掃描 QR Code。"
}
