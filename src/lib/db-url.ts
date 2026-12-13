// DATABASE_URL 的 TLS 強制：遠端 PostgreSQL 必須用 sslmode=require，否則
// 帳密與資料可能以明文走網路。本機回環（localhost / 127.0.0.1 / ::1）
// 例外，因為本機開發／CI 的 Postgres 不一定開啟 TLS。
// 此模組不依賴 Prisma，prisma.config.ts 也可共用。

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])

export function enforceDatabaseTls(connectionString: string): string {
  if (!connectionString) return connectionString
  let url: URL
  try {
    url = new URL(connectionString)
  } catch {
    return connectionString
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return connectionString
  if (LOCAL_HOSTS.has(url.hostname.toLowerCase())) return connectionString
  // 遠端：無論原本是 disable / prefer / 未設定，一律改為 require。
  url.searchParams.set("sslmode", "require")
  return url.toString()
}

export function databaseUrlRequiresTls(connectionString: string): boolean {
  if (!connectionString) return false
  try {
    const url = new URL(connectionString)
    return !LOCAL_HOSTS.has(url.hostname.toLowerCase())
  } catch {
    return false
  }
}
