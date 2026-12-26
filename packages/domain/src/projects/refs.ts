/**
 * The one place that writes and reads the names of things in a project:
 *
 * - a task: `engineering#34`, or `#34` inside its own project;
 * - anything else (doc, folder, file, event): `engineering/Onboarding`, `engineering/Guides/Onboarding`.
 *
 * Reading is case-insensitive and ignores accents the way slugs are made (`Engineering#34` reads as
 * `engineering#34`); what this module writes is always the canonical form. Nothing else builds or
 * splits these strings.
 */
import { Schema } from "effect"
import { slugPart } from "./slug.ts"

/** Task numbers as refs carry them: 1 to 9 digits, no leading zero. */
export const TASK_NUMBER_MAX = 999_999_999

/** One word of a slug as someone may type it: letters, digits and marks of any script, any case. */
const SLUG_TYPED = String.raw`[\p{L}\p{N}\p{M}]+(?:-[\p{L}\p{N}\p{M}]+)*`
const NUMBER = String.raw`[1-9][0-9]{0,8}`

const FULL_TASK = new RegExp(String.raw`^(${SLUG_TYPED})#(${NUMBER})$`, "u")
const SHORT_TASK = new RegExp(String.raw`^#(${NUMBER})$`, "u")
const ITEM = new RegExp(String.raw`^(${SLUG_TYPED})/(.+)$`, "su")
const SCOPE = new RegExp(String.raw`^(${SLUG_TYPED})([#/])(.*)$`, "su")

export interface TaskRefParts {
  readonly slug: string
  readonly number: number
}

export interface ItemRefParts {
  readonly slug: string
  /** The rest after the first `/`: a title, or folders and a title separated by `/`. */
  readonly path: string
}

/** `engineering#34`. */
export const taskRef = (slug: string, number: number): string => `${slug}#${number}`

/** `#34`: a task as named inside its own project. */
export const shortTaskRef = (number: number): string => `#${number}`

/**
 * The task's name as shown where the reader is: short inside `within`, full elsewhere, and short
 * when the reader may not know its project (`slug` null).
 */
export const displayTaskRef = (
  slug: string | null,
  number: number,
  within?: string | null,
): string => (slug === null || within === slug ? shortTaskRef(number) : taskRef(slug, number))

/** `engineering/Onboarding`, `engineering/Guides/Onboarding`. */
export const itemRef = (slug: string, path: string): string => `${slug}/${path}`

/** A typed slug in canonical form, or `null` when it holds no letter or digit. */
export const readSlug = (typed: string): string | null => slugPart(typed) || null

/**
 * `engineering#34` (any case) → `{ slug: "engineering", number: 34 }`. `#34` reads only when
 * `project`, the slug of the project the text belongs to, is given. `owner/repo#34` is not ours.
 */
export const parseTaskRef = (text: string, project?: string | null): TaskRefParts | null => {
  const full = FULL_TASK.exec(text)
  if (full !== null) {
    const slug = readSlug(full[1]!)
    return slug === null ? null : { slug, number: Number(full[2]) }
  }
  if (project === undefined || project === null) return null
  const short = SHORT_TASK.exec(text)
  return short === null ? null : { slug: project, number: Number(short[1]) }
}

/**
 * In running text, as on GitHub: a ref starts the text or follows a space, an opening bracket or a
 * quote, and no letter, digit, `-`, `/` or `#` follows its number. So `owner/repo#34` (GitHub's)
 * and `#343434abc` are not refs.
 */
const BEFORE = String.raw`(?<=^|[\s(\[{<"'“‘«])`
const AFTER = String.raw`(?![\p{L}\p{N}\p{M}\-/#])`
const IN_TEXT = new RegExp(String.raw`${BEFORE}(?:(${SLUG_TYPED}))?#(${NUMBER})${AFTER}`, "gu")

/** A ref found in text: what it names and where it stands. */
export interface TaskRefMatch extends TaskRefParts {
  readonly index: number
  readonly length: number
}

/**
 * Every `engineering#34` in `text`, and every `#34` when `project` (the slug of the project the text
 * belongs to) is given, in order. Whether the task exists is the caller's to check.
 */
export const findTaskRefs = (
  text: string,
  project?: string | null,
): ReadonlyArray<TaskRefMatch> => {
  const found: Array<TaskRefMatch> = []
  for (const match of text.matchAll(IN_TEXT)) {
    const slug = match[1] === undefined ? (project ?? null) : readSlug(match[1])
    if (slug === null) continue
    found.push({ slug, number: Number(match[2]), index: match.index, length: match[0].length })
  }
  return found
}

/** `engineering/Guides/Onboarding` → `{ slug: "engineering", path: "Guides/Onboarding" }`. */
export const parseItemRef = (text: string): ItemRefParts | null => {
  const match = ITEM.exec(text)
  if (match === null) return null
  const slug = readSlug(match[1]!)
  return slug === null ? null : { slug, path: match[2]! }
}

/**
 * A query that names a project first: `engineering#3` limits a search to that project's tasks
 * (`rest` `"3"`), `engineering/onb` to everything in it (`rest` `"onb"`). `null` when the query does
 * not start with a project.
 */
export interface ProjectScope {
  readonly slug: string
  readonly kind: "task" | "item"
  readonly rest: string
}

export const parseProjectScope = (query: string): ProjectScope | null => {
  const match = SCOPE.exec(query.trimStart())
  if (match === null) return null
  const slug = readSlug(match[1]!)
  if (slug === null) return null
  return { slug, kind: match[2] === "#" ? "task" : "item", rest: match[3]! }
}

export const TaskNumber = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: TASK_NUMBER_MAX }),
)

/** A task's full name, `engineering#34`. */
export const TaskRef = Schema.String.check(
  Schema.makeFilter<string>((text) =>
    parseTaskRef(text) === null ? "must be <project>#<number>" : undefined,
  ),
)
export type TaskRef = typeof TaskRef.Type
