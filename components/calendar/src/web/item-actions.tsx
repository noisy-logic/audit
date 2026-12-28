/**
 * The actions the app has for one of the calendar's items, other components' among them
 * (`context.actionsFor`): an event's, or the days shown. The calendar names none of them; nothing
 * is drawn while none is offered.
 */
import type { ActionOn } from "@audit/component-sdk/web"
import { Button, IconButton } from "@audit/kit/button"
import { Menu } from "@audit/kit/menu"
import { Ellipsis } from "lucide-solid"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { useCalendar } from "./app.tsx"

export const ItemActions = (props: {
  readonly place: "event" | "calendar"
  readonly on: ActionOn
  /** The trigger's accessible name. */
  readonly label: string
  /** A visible label beside the icon; an icon alone without. */
  readonly text?: string
  /** Before the action runs (a dialog it was picked in closes). */
  readonly onRun?: () => void
}) => {
  const { context } = useCalendar()
  const [offered, setOffered] = createSignal(context.actionsFor(props.place, props.on).get())
  createEffect(() => {
    const actions = context.actionsFor(props.place, props.on)
    setOffered(actions.get())
    onCleanup(actions.subscribe(() => setOffered(actions.get())))
  })
  return (
    <Show when={offered().length > 0}>
      <Menu
        entries={offered().map((action) => ({
          label: action.label,
          onSelect: () => {
            props.onRun?.()
            action.run()
          },
        }))}
        trigger={(trigger) =>
          props.text === undefined ? (
            <IconButton {...trigger} icon={Ellipsis} label={props.label} />
          ) : (
            <Button {...trigger} variant="ghost" icon={Ellipsis} aria-label={props.label}>
              {props.text}
            </Button>
          )
        }
      />
    </Show>
  )
}
