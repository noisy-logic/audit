/**
 * A screen says what it shows, for components' panels and actions (`openContext`): the item while
 * `item()` gives one, withdrawn when it changes or the screen goes.
 */
import type { OpenItem } from "@audit/component-sdk/web"
import { publishOpenItem, publishOpenProject } from "@audit/web-core/extensions/open-context"
import { createEffect, onCleanup } from "solid-js"

export const useOpenItem = (item: () => OpenItem | null, slot: "item" | "project" = "item") =>
  createEffect(() => {
    const open = item()
    if (open === null) return
    onCleanup(slot === "item" ? publishOpenItem(open) : publishOpenProject(open))
  })
