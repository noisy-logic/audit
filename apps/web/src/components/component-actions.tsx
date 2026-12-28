/**
 * Components' actions where a screen offers them (`contributes.actions`). A screen with a menu of
 * its own (the editor's selection bar, a column's menu) adds `actionEntries(place, target)` to it;
 * one without (a message field) draws `ComponentActionsMenu`. An item's menu (a task, a doc, a
 * channel) lists them by itself (`entityActions`). Nothing is drawn while no action is offered.
 *
 * A field's target is made when the person picks the action, from the editor (`editorTarget`),
 * so the action gets the selection as it was and may give text back after it waited for an answer.
 */
import type { ActionPlace, ActionTarget, OpenItem } from "@audit/component-sdk/web"
import type { MenuEntry } from "@audit/kit/menu"
import { Menu } from "@audit/kit/menu"
import { button, cx } from "@audit/kit/recipes.ts"
import { openContext } from "@audit/web-core/extensions/open-context"
import {
  actionsFor,
  featureActions,
  type FeatureAction,
} from "@audit/web-core/extensions/text-actions"
import type { Editor } from "@tiptap/core"
import { type Accessor, createMemo, Show } from "solid-js"
import { fromStore } from "../lib/reactive.ts"
import { navIcon } from "../shell/nav.ts"

/** What an action needs besides the place; `field` comes from `editorTarget` for text places. */
export type TargetSource = () => Omit<ActionTarget, "place"> | Promise<Omit<ActionTarget, "place">>

/** The actions offered on `place`, followed live. */
export const useComponentActions = (place: ActionPlace): Accessor<ReadonlyArray<FeatureAction>> => {
  const all = fromStore(featureActions)
  return createMemo(() => actionsFor(all(), place))
}

/** Menu entries running each action offered on `place` on what `target` gives. */
export const actionEntries = (
  actions: Accessor<ReadonlyArray<FeatureAction>>,
  place: ActionPlace,
  target: TargetSource,
): ReadonlyArray<MenuEntry> =>
  actions().map((action) => ({
    label: action.label(),
    icon: navIcon(action.icon),
    onSelect: () => void Promise.resolve(target()).then((made) => action.run({ place, ...made })),
  }))

/**
 * The target of a field: the editor's selection (or whole text) as it is now, kept for the action
 * even when the cursor moves on. Its code loads when the action is picked.
 */
export const editorTarget =
  (
    editor: Editor,
    where: "doc" | "task" | "comment" | "message",
    item: OpenItem | null,
  ): TargetSource =>
  async () => {
    // Loaded on pick: the Markdown reader and writer stay out of the screens until an action runs.
    const { editorTextField } = await import("../editor/text-field.ts")
    const { from, to } = editor.state.selection
    return {
      item,
      project: openContext.get().project,
      field: editorTextField(editor, where, item, { from, to }),
    }
  }

/** A menu button of the actions offered on `place`; nothing while none is. */
export const ComponentActionsMenu = (props: {
  readonly place: ActionPlace
  /** The button's accessible name, such as "More for this message". */
  readonly label: string
  readonly target: TargetSource
  readonly class?: string
}) => {
  const actions = useComponentActions(props.place)
  return (
    <Show when={actions().length > 0}>
      <Menu
        entries={actionEntries(actions, props.place, props.target)}
        trigger={(trigger) => (
          <button
            {...trigger}
            type="button"
            aria-label={props.label}
            class={cx(button("ghost", "sm"), props.class)}
          >
            {(() => {
              const Icon = navIcon(actions()[0]?.icon ?? "puzzle")
              return <Icon size={16} aria-hidden="true" />
            })()}
          </button>
        )}
      />
    </Show>
  )
}
