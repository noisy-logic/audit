/**
 * Panels of the whole app that components add (`contributes.panels`): a toggle for each in the top
 * bar, and the open one beside the page from 1024 px, over it below. The panel's frame (its title,
 * Close, the width handle) is the app's; what is inside is the component's slot, whose code loads
 * the first time the panel opens. Without any panel there is nothing here, not even the frame's
 * code.
 */
import { IconButton } from "@audit/kit/button"
import { createMedia } from "@audit/kit/media.ts"
import {
  featurePanels,
  openPanel,
  restorePanel,
  togglePanel,
} from "@audit/web-core/extensions/panels"
import { createEffect, For, Show } from "solid-js"
import { lazy } from "../lib/lazy.ts"
import { fromStore } from "../lib/reactive.ts"
import { navIcon } from "../shell/nav.ts"

const PanelFrame = lazy(() => import("./panel-frame.tsx"))

/** Beside the page from here; over it below. */
export const DOCKED = "(min-width: 64rem)"

/** The DOM id of a panel's toggle, where focus returns when it closes. */
export const toggleId = (panel: string) => `panel-toggle-${panel.replace(/[^a-z0-9-]/gi, "-")}`

/** One toggle per panel, in the top bar's end. */
export const PanelToggles = () => {
  const panels = fromStore(featurePanels)
  const open = fromStore(openPanel)
  return (
    <For each={panels()}>
      {(panel) => (
        <IconButton
          id={toggleId(panel.id)}
          variant="ghost"
          icon={navIcon(panel.icon)}
          label={panel.label()}
          aria-expanded={open()?.id === panel.id}
          aria-controls={open()?.id === panel.id ? `panel-${toggleId(panel.id)}` : undefined}
          onClick={() => togglePanel(panel.id)}
        />
      )}
    </For>
  )
}

/**
 * The open panel, and the one left open last time, opened again beside the page once its
 * component is there (never over the page by itself).
 */
export const PanelDock = () => {
  const panels = fromStore(featurePanels)
  const open = fromStore(openPanel)
  const docked = createMedia(DOCKED)
  createEffect(() => {
    if (panels().length > 0 && docked()) restorePanel()
  })
  return (
    <Show when={open()?.id} keyed>
      {(id) => <PanelFrame id={id} docked={docked()} />}
    </Show>
  )
}
