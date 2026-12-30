/**
 * The `entities.search_text` each entity type indexes next to its title. Commands and the reindex
 * command both build it here so the two never disagree.
 */
import type { JsonNode } from "@audit/editor/json"
import { jsonToSharedText } from "@audit/editor/text"
import { shortTaskRef } from "@audit/domain/projects/refs"

/** Non-empty parts joined by spaces: an entity's search text from its fields. */
export const joinWords = (...parts: ReadonlyArray<string | null | undefined>) =>
  parts
    .filter((part): part is string => part !== null && part !== undefined && part.length > 0)
    .join(" ")

/**
 * A task is found by its number (`#14`) and its description. Its project's slug stays out: a rename
 * would have to rewrite every task, and `engineering#14` is looked up by project and number.
 */
export const taskSearchText = (number: number, description: unknown) =>
  joinWords(shortTaskRef(number), jsonToSharedText(description as JsonNode | null))

/** The name is the title, which is indexed with the text: in both, a snippet would say it twice. */
export const projectSearchText = (slug: string) => slug

export const channelSearchText = (topic: string) => topic
