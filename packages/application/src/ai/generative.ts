/**
 * Generated blocks in answers: who gets them, and the plain-Markdown text version everywhere else.
 *
 * The workspace switch (`AiSettings.generativeUi`) and the person's own preference must both be on.
 * When either is off the instructions are not sent, stored answers read back as their text version,
 * and history replayed to the model is the text version too. Text that leaves an answer for a
 * document, task, event, message or export is always the text version, whoever wrote it.
 */
import type { AiSettings } from "@audit/domain/ai/schema"
import type { UserId } from "@audit/domain/ids"
import { BLOCK_LANGUAGES, hasGeneratedBlocks, splitAnswer } from "@audit/genui/segments"
import { replaceStringLiterals, stringLiterals } from "@audit/genui/strings"
import { textVersion } from "@audit/genui/text"
import { Effect } from "effect"
import { writtenReply } from "./links.ts"
import { AiConversationStore } from "./ports.ts"

/** Whether answers for `userId` may include generated blocks under `settings`. */
export const generativeUiFor = (userId: UserId, settings: AiSettings) =>
  Effect.gen(function* () {
    if (!settings.generativeUi) return false
    const store = yield* AiConversationStore
    const preferences = yield* store.findPreferences(userId)
    return preferences?.generativeUi ?? true
  })

/** `text` with every generated block replaced by its text version; unchanged when it has none. */
export const plainAnswer = (text: string): string =>
  hasGeneratedBlocks(text) ? textVersion(text) : text

/** Stored message parts with each text part as plain Markdown. */
export const plainParts = (parts: unknown): unknown =>
  Array.isArray(parts)
    ? parts.map((part: unknown) =>
        typeof part === "object" &&
        part !== null &&
        "type" in part &&
        part.type === "text" &&
        "text" in part &&
        typeof part.text === "string"
          ? { ...part, text: plainAnswer(part.text) }
          : part,
      )
    : parts

/**
 * A tool call's arguments with every string as plain Markdown, so a block the model put into a
 * draft, a task description or a doc edit becomes its text version before anything stores it.
 */
export const plainArguments = (value: unknown): unknown => {
  if (typeof value === "string") return plainAnswer(value)
  if (Array.isArray(value)) return value.map(plainArguments)
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, plainArguments(entry)]),
    )
  }
  return value
}

const FENCE = "```"

/**
 * An answer with generated blocks, its wikilinks resolved for the person it answers: in the prose,
 * as `writtenReply` resolves them, and in every string of every program, since a program's Markdown
 * strings (cells, list items, captions) render with the same live links.
 */
export const writtenAnswer = (text: string) =>
  Effect.gen(function* () {
    const segments = splitAnswer(text)
    if (!segments.some((segment) => segment.kind === "block")) return yield* writtenReply(text)
    const parts: Array<string> = []
    for (const segment of segments) {
      if (segment.kind === "markdown") {
        parts.push(yield* writtenReply(segment.text))
        continue
      }
      const resolved = new Map<string, string>()
      for (const literal of stringLiterals(segment.program)) {
        if (!literal.includes("[[") || resolved.has(literal)) continue
        resolved.set(literal, yield* writtenReply(literal))
      }
      const program = replaceStringLiterals(segment.program, (value) => resolved.get(value))
      parts.push(
        [`${FENCE}${BLOCK_LANGUAGES[0]}`, program, ...(segment.closed ? [FENCE] : [])].join("\n"),
      )
    }
    return parts.join("\n\n")
  })
