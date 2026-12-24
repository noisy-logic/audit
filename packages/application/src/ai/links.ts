/**
 * Wikilinks the assistant writes. The model writes the Markdown dialect: `[[Title]]`,
 * `[[Title#Heading]]`, `[[ENG-142]]`, `[[@name]]`, `[[~channel]]` and event titles resolve by name
 * among what the person the assistant acts for can see, so every link it writes points at a real
 * entity or stays unresolved. Ids the model wrote itself (lossless comments) are untrusted: only
 * the ones that person can see are kept, exactly as for pasted or imported Markdown.
 */
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { jsonToMarkdown, markdownToJson } from "@audit/editor/markdown"
import type { RichDocKind } from "@audit/editor/sanitize"
import { Effect } from "effect"
import { type Placement, resolveLinks, vetLinkTargets } from "../docs/links.ts"
import { markdownDoc } from "../rich-text.ts"

/**
 * Links in `json` as the assistant may write them: carried ids the acting person cannot see are
 * dropped (the link stays, unresolved), then unresolved links resolve by name among what they can
 * see, like an import from `placement` (`resolveLinks`).
 */
export const resolveWrittenLinks = (json: JsonNode, placement: Placement) =>
  Effect.gen(function* () {
    return (yield* resolveLinks(yield* vetLinkTargets(null, json), placement)).json
  })

/** Assistant-written Markdown as clean rich text with its links resolved. */
export const writtenMarkdown = (
  markdown: string,
  field: string,
  kind: RichDocKind,
  placement: Placement,
) =>
  Effect.gen(function* () {
    const parsed = yield* markdownDoc(markdown, field, kind)
    return yield* resolveWrittenLinks(parsed, placement)
  })

/** Replies are not filed anywhere: their doc links resolve from the workspace space. */
const REPLY_PLACEMENT: Placement = { parentId: WORKSPACE_SPACE_ID as EntityId, projectId: null }

/**
 * An assistant reply with its wikilinks resolved for the person it answers. When a link resolved,
 * the reply is stored as lossless Markdown, whose link comments carry the targets, so it renders
 * as live links; otherwise the text stays exactly as the model wrote it.
 */
export const writtenReply = (text: string) =>
  Effect.gen(function* () {
    const parsed = markdownToJson(text)
    const resolved = yield* resolveWrittenLinks(parsed, REPLY_PLACEMENT)
    return resolved === parsed ? text : jsonToMarkdown(resolved, { mode: "lossless" })
  })
