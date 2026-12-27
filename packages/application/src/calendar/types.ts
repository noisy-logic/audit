/**
 * Calendar's names: its id as a feature (as a component's), its entity types, which keep the bare
 * names they had before components existed, and an event's search text.
 */
import { featureEntityType } from "@audit/domain/entity"
import type { JsonNode } from "@audit/editor/json"
import { jsonToSharedText } from "@audit/editor/text"
import { joinWords } from "../search/text.ts"

export const CALENDAR_FEATURE = "calendar"
export const CALENDAR_TYPE = featureEntityType("calendar")
export const EVENT_TYPE = featureEntityType("event")

/** An event is found by its description and location besides its title. */
export const eventSearchText = (description: unknown, location: string) =>
  joinWords(jsonToSharedText(description as JsonNode | null), location)
