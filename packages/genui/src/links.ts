/**
 * Links a generated block may open: absolute http(s) URLs and paths inside the workspace. Anything
 * else (`javascript:`, `data:`, `file:`, protocol-relative `//host`, backslash tricks) is refused.
 */
export const safeLink = (raw: string): string | null => {
  const value = raw.trim()
  if (value.length === 0 || value.length > 2048) return null
  // Control characters, whitespace and backslashes inside a URL are a smuggling attempt.
  for (const char of value) {
    const code = char.charCodeAt(0)
    if (code <= 0x20 || code === 0x7f || char === "\\") return null
  }
  if (value.startsWith("/")) return value.startsWith("//") ? null : value
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null
  if (url.username !== "" || url.password !== "") return null
  return url.href
}

/** The host a reader is told an external link goes to, or null for a workspace path. */
export const linkHost = (safe: string): string | null =>
  safe.startsWith("/") ? null : new URL(safe).host
