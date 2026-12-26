/**
 * A project's address, made from its name: `São Paulo` → `sao-paulo`. Web and server both call
 * `slugify`; the migration that gave v2 projects their slugs does the same in SQL
 * (`packages/db/drizzle/*_project_slugs`), so a change here changes there too.
 *
 * - lower case; a Latin letter loses its accents (`ã` → `a`, `ß` → `ss`);
 * - letters (Unicode `Alphabetic`) and decimal digits of every other script stay as they are, with
 *   the combining marks that follow them;
 * - everything else becomes one `-`, none at either end;
 * - at most 60 characters; a name with no letter or digit gives `project`.
 */
import { Schema } from "effect"

export const SLUG_MAX = 60
export const SLUG_FALLBACK = "project"

/** Latin letters whose decomposition has no ASCII base. */
const LATIN_SPECIAL: Readonly<Record<string, string>> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  đ: "d",
  ð: "d",
  ł: "l",
  þ: "th",
  ı: "i",
  ħ: "h",
  ŧ: "t",
  ŋ: "n",
}

const ASCII_BASE = /^[a-z0-9]/
const NOT_ASCII_ALNUM = /[^a-z0-9]/g
const KEPT = /^[\p{Alphabetic}\p{Nd}]$/u
const MARK = /^\p{M}$/u

/** The slug's characters without the fallback: `""` when the text has no letter or digit. */
export const slugPart = (text: string): string => {
  let out = ""
  // Whether the last character written was a kept letter, so a following mark belongs to it.
  let inWord = false
  for (const ch of text.toLowerCase()) {
    const decomposed = ch.normalize("NFD")
    if (ASCII_BASE.test(decomposed)) {
      out += decomposed.replace(NOT_ASCII_ALNUM, "")
      inWord = true
    } else if (LATIN_SPECIAL[ch] !== undefined) {
      out += LATIN_SPECIAL[ch]
      inWord = true
    } else if (KEPT.test(ch) || (inWord && MARK.test(ch))) {
      out += ch
      inWord = true
    } else {
      if (inWord) out += "-"
      inWord = false
    }
  }
  const cut = [...out].slice(0, SLUG_MAX).join("")
  return cut.replace(/^-+|-+$/g, "")
}

/** The address a project named `name` asks for, before uniqueness. */
export const slugify = (name: string): string => slugPart(name) || SLUG_FALLBACK

/** Whether `text` is a slug as `slugify` writes it. */
export const isSlug = (text: string): boolean => text.length > 0 && slugPart(text) === text

/**
 * The first of `base`, `base-2`, `base-3`… that `taken` does not hold, cut so the suffix still fits
 * in 60 characters.
 */
export const nextFreeSlug = (base: string, taken: (slug: string) => boolean): string => {
  if (!taken(base)) return base
  for (let n = 2; ; n++) {
    const suffix = `-${n}`
    const head = [...base]
      .slice(0, SLUG_MAX - suffix.length)
      .join("")
      .replace(/-+$/, "")
    const candidate = `${head}${suffix}`
    if (!taken(candidate)) return candidate
  }
}

export const ProjectSlug = Schema.String.check(
  Schema.makeFilter<string>((text) =>
    isSlug(text) ? undefined : "must be a project address as made from its name",
  ),
)
export type ProjectSlug = typeof ProjectSlug.Type
