import { ContextMenu as ContextBase } from "@kobalte/core/context-menu"
import { DropdownMenu } from "@kobalte/core/dropdown-menu"
import Check from "lucide-solid/icons/check"
import ChevronRight from "lucide-solid/icons/chevron-right"
import {
  createMemo,
  createSignal,
  For,
  Index,
  Match,
  onCleanup,
  Show,
  Switch,
  type JSX,
  type Signal,
} from "solid-js"
import type { Icon } from "./button.tsx"
import { passEscapeWhenClosed } from "./escape.ts"
import type { TriggerRender } from "./polymorphic.ts"
import { claimActingKey } from "./pressed-keys.ts"
import { cx, groupLabel, item, popup, separator, shortcut } from "./recipes.ts"
import { controlAt, createTriggerFocus, focusMovedOn, menuOpeners } from "./return-focus.ts"

/**
 * Every menu (dropdown, context menu, row menu, split button) is described by the same entries
 * and drawn by the same code, so they cannot drift apart in spacing, icons or danger styling.
 */
export type MenuEntry =
  | {
      type?: "item"
      label: string
      icon?: Icon
      shortcut?: string
      /** Red text, for destructive actions; place them last, after a separator. */
      danger?: boolean
      disabled?: boolean
      onSelect: () => void
    }
  | {
      type: "checkbox"
      label: string
      /** A swatch before the label (a label's colour), as `#rrggbb`. */
      color?: string
      checked: boolean
      onChange: (checked: boolean) => void
      disabled?: boolean
    }
  | {
      type: "radio"
      value: string
      options: ReadonlyArray<{ value: string; label: string }>
      onChange: (value: string) => void
      /** A choice closes the menu (one pick ends the task, as for a filter); it stays open by default. */
      closeOnSelect?: boolean
    }
  | { type: "group"; label: string; entries: ReadonlyArray<MenuEntry> }
  | {
      type: "submenu"
      label: string
      icon?: Icon
      /** The key that opens these entries elsewhere, shown as an item's. */
      shortcut?: string
      entries: ReadonlyArray<MenuEntry>
    }
  | { type: "separator" }

// Context menus are built from the same parts as dropdown menus; the namespaces differ only by root.
type Parts = typeof DropdownMenu | typeof ContextBase

// Checks and radio dots sit in the icon column, so every label of a menu starts at the same x.
const slot = "flex size-4 shrink-0 items-center justify-center"

/** Whether a menu has an icon column: any item with an icon, a check or a radio, at any depth. */
const hasSlot = (entries: ReadonlyArray<MenuEntry>): boolean =>
  entries.some((entry) =>
    entry.type === "checkbox" || entry.type === "radio"
      ? true
      : entry.type === "group"
        ? hasSlot(entry.entries)
        : entry.type === "separator"
          ? false
          : entry.icon !== undefined,
  )

/** The entry as the given kind, or nothing; keeps the narrowing across `Match`. */
const kind = <K extends "group" | "checkbox" | "radio" | "submenu">(entry: MenuEntry, type: K) =>
  entry.type === type ? (entry as Extract<MenuEntry, { type: K }>) : undefined

const action = (entry: MenuEntry) =>
  entry.type === undefined || entry.type === "item" ? entry : undefined

const nameOf = (entry: MenuEntry) =>
  entry.type === "separator" || entry.type === "radio"
    ? entry.type
    : `${entry.type ?? "item"}:${entry.label}`

/**
 * Gives each entry the id of the element that shows it, across the lists an open menu goes
 * through: the same entry keeps its element wherever it stands now, and one that changed its name
 * in place ("Watch", "Unwatch") does too.
 */
const createRowIds = () => {
  let rows: ReadonlyArray<{ readonly name: string; readonly id: number }> = []
  let made = 0
  return (entries: ReadonlyArray<MenuEntry>): ReadonlyArray<number> => {
    const before = rows
    const free = Map.groupBy(before, (row) => row.name)
    const found = entries.map((entry) => free.get(nameOf(entry))?.shift()?.id)
    const taken = new Set(found)
    let last = -1
    rows = entries.map((entry, index) => {
      let id = found[index]
      if (id === undefined) {
        const inPlace = before[last + 1]
        id = inPlace === undefined || taken.has(inPlace.id) ? made++ : inPlace.id
        taken.add(id)
      }
      const at = before.findIndex((row) => row.id === id)
      if (at !== -1) last = at
      return { name: nameOf(entry), id }
    })
    return rows.map((row) => row.id)
  }
}

/** The submenu open in one menu (its groups included), named by its row. */
type OpenSub = Signal<object | undefined>

// A submenu of many entries (thirty people) scrolls instead of running off the screen, and a long
// name is cut instead of widening it over the page.
const subLimits =
  "max-h-(--kb-popper-content-available-height) max-w-[min(var(--container-submenu),var(--kb-popper-content-available-width))] overflow-y-auto"

// Entries are rebuilt whenever the state they show changes (a check, a radio value), and an open
// menu gains some (a component's code arrives): each keeps its element, so the entry the keyboard
// is on keeps its focus and Enter never runs the one that took its place.
const Entries = (props: {
  parts: Parts
  entries: ReadonlyArray<MenuEntry>
  slot?: boolean
  openSub?: OpenSub
}) => {
  const P = props.parts
  const idsOf = createRowIds()
  // Kobalte closes a submenu once focus leaves it, but our menus are a top layer (see `Menu`), and
  // focus within a top layer never counts as leaving: every submenu passed over stayed open. So the
  // pointer on another row of this menu, or the arrows moving off a row, close the open submenu.
  // Not focus itself: Kobalte also moves it among the rows on its own while a submenu opens.
  const [ownSub, setOwnSub] = createSignal<object>()
  const [openSub, setOpenSub] = props.openSub ?? [ownSub, setOwnSub]
  const leaveSubs = (row?: object) => {
    if (openSub() !== row) setOpenSub(undefined)
  }
  // After Kobalte's own handler, which cancels the move while the pointer heads for the submenu.
  const pointer = (row?: object) => (event: PointerEvent) =>
    queueMicrotask(() => {
      if (event.pointerType === "mouse" && !event.defaultPrevented) leaveSubs(row)
    })
  const leaveOnArrows = (event: KeyboardEvent) => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") leaveSubs()
  }
  const keys = (event: KeyboardEvent) => {
    claimActingKey(event)
    leaveOnArrows(event)
  }
  const rows = createMemo(() => {
    const ids = idsOf(props.entries)
    return new Map(props.entries.map((entry, index) => [ids[index]!, entry]))
  })
  // Items without an icon line up with the labels of items that have one.
  const indent = () => props.slot ?? hasSlot(props.entries)
  return (
    <For each={[...rows().keys()]}>
      {(id) => {
        // An entry that left is read once more before its element goes.
        const entry = createMemo((shown: MenuEntry) => rows().get(id) ?? shown, rows().get(id)!)
        const row = {}
        return (
          <Switch>
            <Match when={entry().type === "separator"}>
              <P.Separator class={separator} />
            </Match>
            <Match when={kind(entry(), "group")}>
              {(group) => (
                <P.Group>
                  <P.GroupLabel class={groupLabel}>{group().label}</P.GroupLabel>
                  <Entries
                    parts={P}
                    entries={group().entries}
                    slot={indent()}
                    openSub={[openSub, setOpenSub]}
                  />
                </P.Group>
              )}
            </Match>
            <Match when={kind(entry(), "checkbox")}>
              {(box) => (
                <P.CheckboxItem
                  class={item}
                  checked={box().checked}
                  onChange={(checked: boolean) => box().onChange(checked)}
                  disabled={box().disabled}
                  closeOnSelect={false}
                  onKeyDown={keys}
                  onPointerMove={pointer()}
                >
                  <span class={slot}>
                    <P.ItemIndicator class={slot}>
                      <Check size={16} aria-hidden="true" />
                    </P.ItemIndicator>
                  </span>
                  <Show when={box().color}>
                    {(color) => (
                      <span
                        class="size-2.5 shrink-0 rounded-full ring-1 ring-line forced-colors:hidden"
                        style={{ "background-color": color() }}
                        aria-hidden="true"
                      />
                    )}
                  </Show>
                  <span class="min-w-0 flex-1 truncate">{box().label}</span>
                </P.CheckboxItem>
              )}
            </Match>
            <Match when={kind(entry(), "radio")}>
              {(radio) => (
                <P.RadioGroup
                  value={radio().value}
                  onChange={(value: string) => radio().onChange(value)}
                >
                  <Index each={radio().options}>
                    {(option) => (
                      <P.RadioItem
                        class={item}
                        value={option().value}
                        closeOnSelect={radio().closeOnSelect === true}
                        onKeyDown={keys}
                        onPointerMove={pointer()}
                      >
                        <span class={slot}>
                          <P.ItemIndicator class="size-1.5 rounded-full bg-current" />
                        </span>
                        <span class="min-w-0 flex-1 truncate">{option().label}</span>
                      </P.RadioItem>
                    )}
                  </Index>
                </P.RadioGroup>
              )}
            </Match>
            <Match when={kind(entry(), "submenu")}>
              {(sub) => (
                <P.Sub
                  overlap
                  gutter={4}
                  open={openSub() === row}
                  onOpenChange={(open) => {
                    if (open) setOpenSub(row)
                    else if (openSub() === row) setOpenSub(undefined)
                  }}
                >
                  <P.SubTrigger
                    class={cx(item, "data-expanded:bg-tint")}
                    onPointerMove={pointer(row)}
                    onKeyDown={leaveOnArrows}
                  >
                    <Show when={sub().icon} fallback={indent() && <span class="size-4 shrink-0" />}>
                      {(icon) => {
                        const Glyph = icon()
                        return (
                          <Glyph size={16} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                        )
                      }}
                    </Show>
                    <span class="min-w-0 flex-1 truncate">{sub().label}</span>
                    <Show when={sub().shortcut}>
                      <kbd class={cx(shortcut, "font-sans")}>{sub().shortcut}</kbd>
                    </Show>
                    <ChevronRight size={16} aria-hidden="true" class="ms-auto opacity-40" />
                  </P.SubTrigger>
                  <P.Portal>
                    <P.SubContent {...passEscapeWhenClosed()} class={cx(popup, subLimits)}>
                      <Entries parts={P} entries={sub().entries} />
                    </P.SubContent>
                  </P.Portal>
                </P.Sub>
              )}
            </Match>
            <Match when={action(entry())}>
              {(action) => (
                <P.Item
                  class={cx(item, action().danger && "text-danger data-highlighted:bg-danger-tint")}
                  disabled={action().disabled}
                  onSelect={() => action().onSelect()}
                  onKeyDown={keys}
                  onPointerMove={pointer()}
                >
                  <Show
                    when={action().icon}
                    fallback={indent() && <span class="size-4 shrink-0" />}
                  >
                    {(icon) => {
                      const Glyph = icon()
                      return (
                        <Glyph
                          size={16}
                          aria-hidden="true"
                          class={cx("shrink-0", !action().danger && "text-fg-subtle")}
                        />
                      )
                    }}
                  </Show>
                  <span class="min-w-0 flex-1 truncate">{action().label}</span>
                  <Show when={action().shortcut}>
                    <kbd class={cx(shortcut, "font-sans")}>{action().shortcut}</kbd>
                  </Show>
                </P.Item>
              )}
            </Match>
          </Switch>
        )
      }}
    </For>
  )
}

export type MenuProps = {
  entries: ReadonlyArray<MenuEntry>
  trigger: TriggerRender
  placement?: "bottom-start" | "bottom-end" | "top-start" | "top-end" | "right-start"
  /** At least as wide as its trigger (a switcher in a header), instead of as wide as its items. */
  matchTriggerWidth?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

/**
 * While a menu is open, a finger dragging outside it does not scroll the page away from under it.
 * Menus are not modal: the modal lock hid the page from assistive technology, blocked its pointer
 * events and its scrolling through the body's styles, which restyled the whole page on every open
 * and close. A menu needs none of it; this keeps the one thing it was for on touch screens.
 */
const holdTouchScroll = (content: HTMLElement) => {
  const hold = (event: TouchEvent) => {
    if (!(event.target instanceof Node && content.contains(event.target))) event.preventDefault()
  }
  document.addEventListener("touchmove", hold, { passive: false })
  onCleanup(() => document.removeEventListener("touchmove", hold))
}

/** A dropdown menu opened by a button. */
export const Menu = (props: MenuProps) => {
  const closed = passEscapeWhenClosed()
  const back = createTriggerFocus()
  return (
    <DropdownMenu
      modal={false}
      placement={props.placement ?? "bottom-start"}
      gutter={4}
      open={props.open}
      onOpenChange={props.onOpenChange}
    >
      <DropdownMenu.Trigger ref={back.ref} as={(trigger: object) => props.trigger(trigger)} />
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          ref={(element) => {
            closed.ref(element)
            holdTouchScroll(element)
          }}
          onEscapeKeyDown={closed.onEscapeKeyDown}
          onInteractOutside={back.onInteractOutside}
          onCloseAutoFocus={(event: Event) => {
            back.onCloseAutoFocus(event)
            leaveMovedFocus(event)
          }}
          // A top layer for the screen reader too: inside a dialog, which hides what is outside
          // it, the entries would be there for the eye only.
          data-kb-top-layer=""
          class={cx(
            popup,
            // Never larger than the room the screen leaves: long entries are cut, a long menu
            // scrolls, nothing is off screen.
            "max-w-(--kb-popper-content-available-width) max-h-(--kb-popper-content-available-height) overflow-y-auto",
            props.matchTriggerWidth && "w-(--kb-popper-anchor-width)",
          )}
        >
          <Entries parts={DropdownMenu} entries={props.entries} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  )
}

export type ContextMenuProps = {
  /** The menu's name (`Actions for ENG-11`): one menu serves many items. */
  label?: string
  /** Read only while the menu is open, so a menu shared by many items builds one item's entries. */
  entries: ReadonlyArray<MenuEntry>
  /** The area that opens the menu on right click, long press or Shift+F10. */
  children: JSX.Element
  class?: string
  /**
   * Whether a right click or long press on this element of the area opens the menu (else the
   * browser's own does); a menu shared by many items notes here which one it opens for.
   */
  accepts?: (target: Element) => boolean
  onOpenChange?: (open: boolean) => void
  /**
   * Hands over a way to open the menu under an element of the area (an item's "…" button), so
   * one menu serves many items instead of each carrying its own. From the keyboard it starts on
   * its first item, as a menu button does.
   */
  opener?: (openAt: (anchor: HTMLElement, fromKeyboard: boolean) => void) => void
}

/**
 * The same menu, opened on the area it wraps. Opened from the keyboard (Shift+F10, the menu key) it
 * starts on its first item, as a menu button does; a right click leaves the pointer to choose.
 */
export const ContextMenu = (props: ContextMenuProps) => {
  let fromKeyboard = false
  let content: HTMLDivElement | undefined
  let area: HTMLElement | undefined
  /** The control the menu opened for: given focus back by an overlay one of its items opens. */
  let opener: HTMLElement | null = null
  const closed = passEscapeWhenClosed()
  const [refused, setRefused] = createSignal(false)
  let open = false
  const ask = (event: Event) =>
    setRefused(
      props.accepts !== undefined &&
        !(event.target instanceof Element && props.accepts(event.target)),
    )
  const openAt = (anchor: HTMLElement, keyboard: boolean) => {
    // A press inside the area does not close the menu (Kobalte counts the area as its trigger):
    // clicked again, the "…" closes it, as a menu button does, instead of opening it once more.
    if (open && !keyboard) {
      content?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      return
    }
    // Kobalte opens a context menu at the point of a `contextmenu` event: under the anchor here.
    const box = anchor.getBoundingClientRect()
    fromKeyboard = keyboard
    anchor.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: box.left,
        clientY: box.bottom + 4,
      }),
    )
  }
  props.opener?.(openAt)
  return (
    <ContextBase
      modal={false}
      onOpenChange={(next) => {
        open = next
        props.onOpenChange?.(next)
      }}
    >
      <ContextBase.Trigger
        ref={(element) => (area = element)}
        class={props.class}
        disabled={refused()}
        onKeyDown={(event: KeyboardEvent) => {
          // Opened here, not left to the browser: macOS and some engines fire no `contextmenu`.
          if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
            if (!(event.target instanceof HTMLElement)) return
            event.preventDefault()
            openAt(event.target, true)
          }
        }}
        onContextMenu={(event: MouseEvent) => {
          opener =
            event.target instanceof Element && area !== undefined
              ? controlAt(event.target, area)
              : null
          ask(event)
        }}
        onPointerDown={(event: PointerEvent) => {
          fromKeyboard = false
          ask(event)
        }}
      >
        {props.children}
      </ContextBase.Trigger>
      <ContextBase.Portal>
        {/* Kobalte opens a context menu with focus on the menu itself, and puts it back there after
            the first item takes it; from the keyboard each such return goes on to the first item. */}
        <ContextBase.Content
          ref={(element) => {
            content = element
            if (opener !== null) menuOpeners.set(element, opener)
            closed.ref(element)
            holdTouchScroll(element)
          }}
          onEscapeKeyDown={closed.onEscapeKeyDown}
          onCloseAutoFocus={leaveMovedFocus}
          // A top layer for the screen reader too: inside a dialog, which hides what is outside
          // it, the entries would be there for the eye only.
          data-kb-top-layer=""
          aria-label={props.label}
          class={cx(popup, "max-h-(--kb-popper-content-available-height) overflow-y-auto")}
          onFocusIn={(event: FocusEvent) => {
            if (fromKeyboard && event.target === content)
              content.querySelector<HTMLElement>("[role^=menuitem]")?.focus()
          }}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key !== "Shift" && event.key !== "F10") fromKeyboard = false
          }}
        >
          <Entries parts={ContextBase} entries={props.entries} />
        </ContextBase.Content>
      </ContextBase.Portal>
    </ContextBase>
  )
}

/** A menu whose item moved focus on (opened a panel, a dialog) leaves it there on closing. */
const leaveMovedFocus = (event: Event) => {
  if (focusMovedOn(event)) event.preventDefault()
}
