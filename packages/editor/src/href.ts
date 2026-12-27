/**
 * The link rule on its own, so code that only follows links (the app's link handling) does not
 * load the editor's schema with the rest of `sanitize.ts`.
 */

/** Longer link destinations lose their link mark. */
export const HREF_MAX = 2_048

const SCHEME = /^[a-z][a-z0-9+.-]*:/i
/** Schemes a link may navigate to. Everything else, including `javascript:`, is dropped. */
const LINK_SCHEME = /^(https?|mailto|tel):/i
/** Protocol-relative and backslash forms ("//host", "/\host") name another host in browsers. */
const HOST_RELATIVE = /^[/\\]{2}/

/**
 * Whether a link destination is safe to navigate to: `http(s)`, `mailto`, `tel` or a same-host
 * relative path, at most `HREF_MAX` long. Browsers ignore control characters and spaces inside a
 * URL, so the check strips them first.
 */
export const isSafeHref = (href: string): boolean => {
  if (href.length > HREF_MAX) return false
  const effective = [...href].filter((char) => char.charCodeAt(0) > 0x20).join("")
  return SCHEME.test(effective) ? LINK_SCHEME.test(effective) : !HOST_RELATIVE.test(effective)
}
