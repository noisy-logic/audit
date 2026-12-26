/**
 * The state of one editor's picker (`@`, `[[`, `![[`, `#`) outside any interface: the trigger
 * extension, the open trigger, the highlighted row and what the keys do while it is open. The
 * interface runs the queries for the rows (`picker-rows`), draws the menu and gives the session
 * its key handler on each render, so the keys always see the rows on screen.
 */
import { t } from "@lingui/core/macro"
import type { EditorView } from "@tiptap/pm/view"
import { type Readable, type Store, createStore } from "../store.ts"
import { toast } from "../toast.ts"
import type { WikilinkQuery } from "../docs/wikilink-query.ts"
import type { MentionItem, PickerExtension, PickerTrigger, WikilinkItem } from "./mention-picker.ts"
import {
  type MentionTab,
  closeLinkAsTyped,
  mentionTabStep,
  pickerKey,
  projectCompletion,
  type WikilinkRow,
} from "./picker-rows.ts"

export interface PickerSession<Item> {
  /** Add it to the editor's extensions. */
  readonly extension: PickerExtension<Item>
  /** The open trigger; `null` while the picker is closed. */
  readonly trigger: Readable<PickerTrigger<Item> | null>
  /** The highlighted row, before `activeRow` keeps it inside the rows. */
  readonly index: Store<number>
  /** What a key does while the picker is open; `true` when the picker used it. */
  readonly setKeyHandler: (handler: (event: KeyboardEvent) => boolean) => void
}

/**
 * A session over `picker`. With `resetOnTrigger`, every keystroke in the trigger puts the
 * highlight back on the first row (the rows change with the text); the `@` picker keeps it.
 */
export const createPickerSession = <Item>(
  picker: PickerExtension<Item>,
  options: { readonly resetOnTrigger: boolean },
): PickerSession<Item> => {
  const trigger = createStore<PickerTrigger<Item> | null>(null)
  const index = createStore(0)
  let keyHandler: (event: KeyboardEvent) => boolean = () => false
  const extension = picker.configure({
    onTrigger: (next) => {
      trigger.set(next)
      if (options.resetOnTrigger) index.set(0)
    },
    onKeyDown: (event) => keyHandler(event),
  })
  return {
    extension,
    trigger,
    index,
    setKeyHandler: (handler) => {
      keyHandler = handler
    },
  }
}

/** Arrows and Enter over `rows`: moves the highlight or chooses the highlighted row. */
export const rowKey = <Row>(
  event: KeyboardEvent,
  index: Store<number>,
  active: number,
  rows: ReadonlyArray<Row>,
  choose: (row: Row) => void,
): boolean => {
  const action = pickerKey(event.key, active, rows.length)
  if (action === null) return false
  if ("move" in action) index.set(action.move)
  else {
    const row = rows[action.choose]
    if (row !== undefined) choose(row)
  }
  return true
}

/** The `@` picker's keys: Alt with Left or Right changes the type tab, then the rows' keys. */
export const mentionKey = <Row>(
  event: KeyboardEvent,
  session: PickerSession<MentionItem>,
  state: {
    readonly tab: MentionTab
    readonly active: number
    readonly rows: ReadonlyArray<Row>
  },
  actions: { readonly selectTab: (tab: MentionTab) => void; readonly choose: (row: Row) => void },
): boolean => {
  if (session.trigger.get() === null) return false
  const nextTab = mentionTabStep(event, state.tab)
  if (nextTab !== null) {
    actions.selectTab(nextTab)
    session.index.set(0)
    return true
  }
  return rowKey(event, session.index, state.active, state.rows, actions.choose)
}

/**
 * The `[[` picker's keys: Shift+Enter links what was typed as it is (not for `[[@` and `[[~`),
 * then the rows' keys.
 */
export const wikilinkKey = (
  event: KeyboardEvent,
  session: PickerSession<WikilinkItem>,
  state: {
    readonly parsed: WikilinkQuery
    readonly view: EditorView | undefined
    readonly active: number
    readonly rows: ReadonlyArray<WikilinkRow>
  },
  choose: (row: WikilinkRow) => void,
): boolean => {
  if (session.trigger.get() === null) return false
  if (
    event.key === "Enter" &&
    event.shiftKey &&
    state.parsed.kind !== "people" &&
    state.parsed.kind !== "channel"
  ) {
    if (state.view === undefined) return false
    closeLinkAsTyped(state.view)
    return true
  }
  // `/` on a project's row completes its name, as Tab and Enter do (`chooseWikilinkRow`).
  const row = state.rows[state.active]
  const completion = row?.kind === "project" ? projectCompletion(event.key, row.project) : null
  if (event.key === "/" && completion !== null) {
    session.trigger.get()?.complete(completion)
    return true
  }
  return rowKey(event, session.index, state.active, state.rows, choose)
}

/**
 * Inserts a `[[` row: a target as it is, "Create doc" once `createDoc` made the doc. The insert
 * uses the trigger open by then: the person may have kept typing meanwhile.
 */
export const chooseWikilinkRow = (
  session: PickerSession<WikilinkItem>,
  row: WikilinkRow,
  alias: string | null,
  createDoc: (title: string) => Promise<{ readonly id: string; readonly title: string }>,
): void => {
  if (row.kind === "target") {
    session.trigger.get()?.insert(row.item)
    return
  }
  if (row.kind === "project") {
    // A project is not linked from here: its row limits the query to it.
    session.trigger.get()?.complete(projectCompletion("Tab", row.project)!)
    return
  }
  createDoc(row.title).then(
    (doc) =>
      session.trigger.get()?.insert({
        targetType: "doc",
        targetId: doc.id,
        title: doc.title,
        anchor: null,
        alias,
      }),
    () => toast({ tone: "error", title: t`Could not create the doc` }),
  )
}

const LISTBOX_ATTRIBUTES = [
  "aria-haspopup",
  "aria-autocomplete",
  "aria-expanded",
  "aria-controls",
  "aria-activedescendant",
]

/**
 * Listbox semantics for a suggestion popup opened from an editor that keeps focus: while the list
 * shows, the focused editor says it controls the list `listId` and names the active option, so a
 * screen reader announces the suggestions and each one the arrow keys reach. Call again when the
 * active option changes; the returned function takes the attributes away.
 */
export const linkSuggestionListbox = (listId: string, activeId: string | null): (() => void) => {
  const owner = document.activeElement
  if (!(owner instanceof HTMLElement) || !owner.isContentEditable) return () => undefined
  owner.setAttribute("aria-haspopup", "listbox")
  owner.setAttribute("aria-autocomplete", "list")
  owner.setAttribute("aria-expanded", "true")
  owner.setAttribute("aria-controls", listId)
  if (activeId === null) owner.removeAttribute("aria-activedescendant")
  else owner.setAttribute("aria-activedescendant", activeId)
  return () => {
    for (const name of LISTBOX_ATTRIBUTES) owner.removeAttribute(name)
  }
}
