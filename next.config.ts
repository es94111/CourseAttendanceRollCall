import type { NextConfig } from "next"

const contentSecurityPolicy = [
  "default-src 'self'",
  // script-src / style-src 仍含 'unsafe-inline'：Next.js 內聯腳本與樣式是
  // 框架執行所需，移除會破壞 hydration；改用 nonce 需框架層支援，本版列為
  // 已知限制（見 docs/security-known-limitations.md）。至少收緊 img-src：
  // 過去 `https:` 允許任意外站圖片，現僅允許本站、data/blob 與 Google 頭像。
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""} https://challenges.cloudflare.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://lh3.googleusercontent.com",
  "font-src 'self' data:",
  "connect-src 'self' https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "manifest-src 'self'",
  "worker-src 'none'",
  "media-src 'none'"
].join("; ")

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // same-origin-allow-popups：保留 Google OAuth 可能開啟的彈出視窗回傳通道，
  // 同時隔離其他跨來源視窗對本頁的 window.opener 存取。
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload"
  }
]

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingIncludes: {
    "/**/*": ["./node_modules/.prisma/client/**"]
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders
      },
      {
        source: "/:scanner(login|checkin)",
        headers: [
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" }
        ]
      }
    ]
  }
}

export default nextConfig
