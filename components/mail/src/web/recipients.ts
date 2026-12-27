/**
 * A recipient field: addresses as removable chips, typed or pasted, with suggestions from the
 * people mail was exchanged with (`contactsQuery`). The interface draws the field as a combobox;
 * this decides what typing, pasting and each key do.
 */
import type { Contact } from "./api.ts"
import { parseAddresses } from "./format.ts"
import type { Mailbox } from "./types.ts"

/** How long typing pauses before the suggestions are asked for. */
export const SUGGEST_DELAY_MS = 200

/** Pasted text with one of these holds several addresses: it is added at once. */
export const SEVERAL_ADDRESSES = /[,;\n]/

/**
 * `value` with the addresses in `text` added (each once, whatever its case), and the parts of
 * `text` that are not addresses, left in the field to fix.
 */
export const addTyped = (
  value: ReadonlyArray<Mailbox>,
  text: string,
): { readonly value: ReadonlyArray<Mailbox>; readonly pending: string } => {
  const { mailboxes, invalid } = parseAddresses(text)
  const known = new Set(value.map((entry) => entry.address.toLowerCase()))
  return {
    value: [...value, ...mailboxes.filter((entry) => !known.has(entry.address.toLowerCase()))],
    pending: invalid.join(", "),
  }
}

export const contactMailbox = (contact: Contact): Mailbox =>
  contact.name === "" ? { address: contact.address } : contact

/**
 * The suggestions to show: they answer the debounced `query`, so only while it is still what the
 * field holds, without the addresses already chosen.
 */
export const visibleSuggestions = (
  query: string,
  pending: string,
  contacts: ReadonlyArray<Contact>,
  value: ReadonlyArray<Mailbox>,
): ReadonlyArray<Contact> =>
  query !== "" && query === pending.trim()
    ? contacts.filter((contact) => !value.some((entry) => entry.address === contact.address))
    : []

/** What a key pressed in the field does; `prevent` stops the key's own effect. */
export type RecipientKey =
  | { readonly kind: "move"; readonly active: number }
  | { readonly kind: "choose"; readonly contact: Contact }
  | { readonly kind: "commit"; readonly prevent: boolean }
  | { readonly kind: "close" }
  | { readonly kind: "removeLast" }
  | null

export interface RecipientFieldState {
  readonly value: ReadonlyArray<Mailbox>
  /** The text typed but not yet turned into an address. */
  readonly pending: string
  /** The suggestion list is open and has rows. */
  readonly showList: boolean
  readonly suggestions: ReadonlyArray<Contact>
  readonly active: number
  /** The person moved the highlight since typing: only then does Enter pick a suggestion over a
   * complete address they typed. */
  readonly moved: boolean
}

/**
 * Arrows move through the suggestions; Enter, Tab, comma and semicolon take the highlighted
 * suggestion (comma never does) or turn the typed text into addresses; Escape closes the list;
 * Backspace in an empty field removes the last address.
 */
export const recipientKey = (key: string, state: RecipientFieldState): RecipientKey => {
  const { showList, suggestions, active, pending } = state
  if (showList && key === "ArrowDown") {
    return { kind: "move", active: Math.min(suggestions.length - 1, active + 1) }
  }
  if (showList && key === "ArrowUp") return { kind: "move", active: Math.max(0, active - 1) }
  if (key === "Enter" || key === "," || key === ";" || key === "Tab") {
    const typed = parseAddresses(pending)
    const complete = typed.invalid.length === 0 && typed.mailboxes.length === 1
    const exact = complete
      ? suggestions.find(
          (contact) => contact.address.toLowerCase() === typed.mailboxes[0]!.address.toLowerCase(),
        )
      : undefined
    const chosen = !showList ? undefined : state.moved || !complete ? suggestions[active] : exact
    if (chosen !== undefined && key !== ",") return { kind: "choose", contact: chosen }
    if (pending.trim() === "") return null
    return { kind: "commit", prevent: key !== "Tab" }
  }
  if (key === "Escape" && showList) return { kind: "close" }
  if (key === "Backspace" && pending === "" && state.value.length > 0) return { kind: "removeLast" }
  return null
}
