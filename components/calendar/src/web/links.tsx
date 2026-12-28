/**
 * What an event is scheduled for: its tasks, docs and threads, each opening where it lives, and
 * the app's picker to link one more (`context.pickItem`). The form and the details share them.
 */
import type { WebContext } from "@audit/component-sdk/web"
import { Button, IconButton } from "@audit/kit/button"
import { Link2, X } from "lucide-solid"
import { For, Show } from "solid-js"
import type { EventLink, EventLinkKind } from "../types.ts"
import { useCalendar } from "./app.tsx"

/** Where a linked item opens; a thread opens nowhere of its own. */
const hrefOf = (link: EventLink): string | undefined =>
  link.kind === "task" ? `/t/${link.id}` : link.kind === "doc" ? `/docs/${link.id}` : undefined

/** The kinds the picker offers, by the item type the app's search names them. */
const PICKED_KINDS: Readonly<Record<string, EventLinkKind>> = { task: "task", doc: "doc" }

/**
 * Asks the person for a task or doc to link, of those not linked yet; `null` when they closed the
 * picker.
 */
export const pickLink = async (
  context: WebContext,
  title: string,
  linked: ReadonlyArray<string>,
): Promise<EventLink | null> => {
  const picked = await context.pickItem({ types: Object.keys(PICKED_KINDS), title, linked })
  const kind = picked === null ? undefined : PICKED_KINDS[picked.type]
  return picked === null || kind === undefined ? null : { kind, id: picked.id, title: picked.title }
}

export const LinkedItems = (props: {
  readonly links: ReadonlyArray<EventLink>
  /** Offered when the person may change the event. */
  readonly onRemove?: (link: EventLink) => void
}) => {
  const { context, t } = useCalendar()
  return (
    <ul class="cal-links">
      <For each={props.links}>
        {(link) => (
          <li>
            <span class="cal-muted">{t(link.kind)}</span>
            <Show when={hrefOf(link)} fallback={<span class="cal-link-title">{link.title}</span>}>
              {(href) => (
                <a
                  class="cal-link-title cal-link"
                  href={href()}
                  onClick={(event) => {
                    if (event.ctrlKey || event.metaKey || event.shiftKey) return
                    event.preventDefault()
                    context.open(href())
                  }}
                >
                  {link.title}
                </a>
              )}
            </Show>
            <Show when={props.onRemove}>
              {(remove) => (
                <IconButton
                  icon={X}
                  size="sm"
                  label={t("removeLink", { title: link.title })}
                  onClick={() => remove()(link)}
                />
              )}
            </Show>
          </li>
        )}
      </For>
    </ul>
  )
}

/** The button that opens the picker; `onPick` gets the item, unless it is linked already. */
export const LinkButton = (props: {
  readonly links: ReadonlyArray<EventLink>
  /** Linked too, though not in `links` (the item a new event is scheduled for). */
  readonly also?: ReadonlyArray<string>
  readonly onPick: (link: EventLink) => void
}) => {
  const { context, t } = useCalendar()
  return (
    <Button
      variant="ghost"
      icon={Link2}
      class="cal-link-add"
      onClick={async () => {
        const link = await pickLink(context, t("linkItem"), [
          ...props.links.map((kept) => kept.id),
          ...(props.also ?? []),
        ])
        if (link !== null && !props.links.some((kept) => kept.id === link.id)) props.onPick(link)
      }}
    >
      {t("linkItem")}
    </Button>
  )
}
