/**
 * The limits the forms check before asking the server, which checks them again. One place, so
 * every interface offers the same fields.
 */
export const FIELD_LIMITS = {
  /** Passwords: sign-up, invites, reset, change, and the minimum the admin page states. */
  passwordMin: 10,
  personName: 120,
  personTitle: 120,
  workspaceName: 80,
  teamName: 80,
  teamSlug: 60,
  projectKeyMin: 2,
  projectKeyMax: 6,
  projectName: 120,
  inviteNote: 500,
  passkeyName: 60,
  aiProviderName: 120,
  aiProviderUrl: 500,
  aiProviderKey: 500,
  aiModel: 200,
} as const

/** A `YYYY-MM-DD` day, as date filters carry it. */
export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** A `YYYY-MM` month, as the AI usage report takes it. */
export const MONTH_PATTERN = /^\d{4}-\d{2}$/

/** "Firefox · Linux" from a user agent string; the raw string when nothing is recognised. */
export const describeAgent = (
  agent: string,
): { readonly label: string; readonly mobile: boolean } => {
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /OPR\//.test(agent)
      ? "Opera"
      : /Firefox\//.test(agent)
        ? "Firefox"
        : /Chrome\//.test(agent)
          ? "Chrome"
          : /Safari\//.test(agent)
            ? "Safari"
            : undefined
  const os = /Android/.test(agent)
    ? "Android"
    : /iPhone|iPad|iPod/.test(agent)
      ? "iOS"
      : /Mac OS X/.test(agent)
        ? "macOS"
        : /Windows/.test(agent)
          ? "Windows"
          : /Linux/.test(agent)
            ? "Linux"
            : undefined
  const mobile = /Mobi|Android|iPhone|iPad/.test(agent)
  if (browser === undefined || os === undefined) return { label: agent, mobile }
  return { label: `${browser} · ${os}`, mobile }
}
