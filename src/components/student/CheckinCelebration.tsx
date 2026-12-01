// 簽到成功時的純 CSS 慶祝效果：彩帶碎片以 CSS 動畫落下，不載入任何
// 外部函式庫，也不產生額外網路請求。碎片的位置、延遲與顏色由序號以
// 固定公式推導，伺服器與瀏覽器渲染結果一致，不使用 Math.random 以
// 避免 hydration 不一致。動畫在 globals.css 的 prefers-reduced-motion
// 規則下會自動停用，本元件僅供裝飾並以 aria-hidden 隱藏。

const CONFETTI_COLORS = ["#0d9488", "#14b8a6", "#f97316", "#f59e0b", "#2563eb", "#5eead4"]
const PIECE_COUNT = 16

export function CheckinCelebration() {
  return (
    <div className="checkin-celebration" aria-hidden="true">
      {Array.from({ length: PIECE_COUNT }, (_, index) => {
        const left = (index * 61) % 100
        const delay = ((index * 37) % 10) / 10
        const duration = 2.4 + ((index * 53) % 10) / 8
        const color = CONFETTI_COLORS[index % CONFETTI_COLORS.length]
        const round = index % 3 === 0
        return (
          <span
            key={left}
            className="checkin-confetti-piece"
            style={{
              left: `${left}%`,
              backgroundColor: color,
              borderRadius: round ? "50%" : "2px",
              animationDelay: `${delay}s`,
              animationDuration: `${duration}s`
            }}
          />
        )
      })}
    </div>
  )
}
