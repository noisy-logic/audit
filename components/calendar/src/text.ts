/**
 * An event's search text: the words of its description and its location. Only the text the
 * description holds goes in, never the labels of its links and mentions, which may name things
 * some of the event's readers may not see.
 */
const textOf = (node: unknown): string => {
  if (typeof node !== "object" || node === null) return ""
  const { text, content } = node as { readonly text?: unknown; readonly content?: unknown }
  if (typeof text === "string") return text
  if (!Array.isArray(content)) return ""
  // Runs of text in one paragraph join as they are; blocks are apart.
  const inline = content.some((child) => typeof (child as { text?: unknown })?.text === "string")
  return content.map(textOf).join(inline ? "" : " ")
}

export const eventSearchText = (description: unknown, location: string): string =>
  `${textOf(description)} ${location}`.replace(/\s+/g, " ").trim()

/** An event's description as plain words, for the assistant. */
export const descriptionText = (description: unknown): string =>
  textOf(description).replace(/\s+/g, " ").trim()
