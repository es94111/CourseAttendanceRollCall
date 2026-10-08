// 在學生／使用者看到的錯誤畫面上，以等寬字體顯示穩定的錯誤代碼。
// 讓學生回報問題時能提供明確代碼（而非僅憑中文訊息），管理員可在
// 「錯誤紀錄」頁面用同一組代碼查詢，對齊常見 API（Stripe／AWS）錯誤代碼的作法。
export function ErrorCodeBadge({ code }: { code: string }) {
  return (
    <p className="error-code-chip" style={{ margin: "8px 0 0" }}>
      錯誤代碼：<code className="code-chip">{code}</code>
    </p>
  )
}
