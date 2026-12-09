/**
 * Google 登入時，Email 是否已通過 Google 驗證。
 *
 * 帳號是以 Email 對應既有使用者（allowDangerousEmailAccountLinking），未驗證的 Email
 * 不可拿來繼承既有帳號的角色與學生綁定。只接受布林值 true：欄位缺漏、false 或字串
 * 一律視為未驗證。
 */
export function hasVerifiedGoogleEmail(
  profile: { email_verified?: unknown } | null | undefined
): boolean {
  return profile?.email_verified === true
}
