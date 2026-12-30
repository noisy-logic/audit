/** A doc pane's bar: history, presence, commenting, reading and the doc's menu. */
import type { DocDetail } from "@audit/domain/docs/schema"
import { roleAtLeast } from "@audit/domain/roles"
import { Avatar } from "@audit/kit/avatar"
import { IconButton } from "@audit/kit/button"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { badge } from "@audit/kit/recipes.ts"
import type { JsonNode } from "@audit/editor/json"
import { callApi } from "@audit/web-core/api"
import type { CollabUser } from "@audit/web-core/editor/collab-extensions"
import { requestPaneCommand } from "@audit/web-core/docs/pane-commands"
import { toast } from "@audit/web-core/toast"
import { useQueryClient } from "@tanstack/solid-query"
import { t } from "@lingui/core/macro"
import ArrowLeft from "lucide-solid/icons/arrow-left"
import ArrowLeftRight from "lucide-solid/icons/arrow-left-right"
import ArrowRight from "lucide-solid/icons/arrow-right"
import BookOpen from "lucide-solid/icons/book-open"
import Ellipsis from "lucide-solid/icons/ellipsis"
import MessageSquarePlus from "lucide-solid/icons/message-square-plus"
import PanelRight from "lucide-solid/icons/panel-right"
import PencilLine from "lucide-solid/icons/pencil-line"
import Sparkles from "lucide-solid/icons/sparkles"
import X from "lucide-solid/icons/x"
import { openContext } from "@audit/web-core/extensions/open-context"
import type { Editor } from "@tiptap/core"
import { For, Show } from "solid-js"
import {
  actionEntries,
  editorTarget,
  useComponentActions,
} from "../components/component-actions.tsx"
import type { DocPaneProps } from "./doc-pane.tsx"
import { exportEntries } from "./vault/vault-menu.tsx"

export const PaneBar = (bar: {
  props: DocPaneProps
  doc: DocDetail | undefined
  people: ReadonlyArray<CollabUser>
  /** Comments on the selected text; only for people who may comment. */
  onComment?: () => void
  /** Starts loading the editor, on the hover or focus of the switch to editing. */
  onWarmEditor?: () => void
  /** The doc's editor while it shows: components' actions on its whole text run on it. */
  editor?: Editor
}) => {
  const props = bar.props
  const onText = useComponentActions("text")
  const onDoc = useComponentActions("doc")
  const componentEntries = (current: DocDetail): ReadonlyArray<MenuEntry> => {
    const item = { kind: "doc", id: current.id, title: current.title }
    const editor = bar.editor
    const entries = [
      ...(editor === undefined
        ? []
        : actionEntries(
            onText,
            "text",
            editorTarget(
              editor,
              () => "doc",
              () => item,
              "whole",
            ),
          )),
      ...actionEntries(onDoc, "doc", () => ({
        item,
        project: openContext.get().project,
        field: null,
      })),
    ]
    // Every action on a doc comes from the assistant: one submenu keeps the doc's own actions in
    // sight; a lone action needs no submenu.
    return entries.length === 0
      ? []
      : [
          { type: "separator" as const },
          ...(entries.length === 1
            ? entries
            : [{ type: "submenu" as const, label: t`Assistant`, icon: Sparkles, entries }]),
        ]
  }
  const queryClient = useQueryClient()
  /**
   * The whole doc as Markdown, links to what the reader may not see reading "Restricted item":
   * from the editor with unsaved keys included; reading and source views have none, so the text
   * as last saved, which the server writes for this reader.
   */
  const copyWhole = async (current: DocDetail) => {
    const editor = bar.editor
    if (editor !== undefined) {
      // Part of the editor's chunk, loaded already: a static import would put the editor's schema
      // in the docs page's first load.
      const { copyMarkdown } = await import("@audit/web-core/editor/restricted-clipboard")
      return copyMarkdown(queryClient, editor.getJSON() as JsonNode)
    }
    try {
      const markdown = await callApi((api) =>
        api.docs.exportMarkdown({ params: { docId: current.id }, query: {} }),
      )
      await navigator.clipboard.writeText(markdown)
      toast({ tone: "success", title: t`Copied as Markdown` })
    } catch {
      toast({ tone: "error", title: t`Could not copy` })
    }
  }
  const canWrite = () => bar.doc !== undefined && roleAtLeast(bar.doc.myRole, "editor")
  const canDelete = () =>
    bar.doc !== undefined &&
    (bar.doc.createdBy === props.me.userId || roleAtLeast(bar.doc.myRole, "manager"))
  const entries = (): ReadonlyArray<MenuEntry> => {
    const current = bar.doc
    if (current === undefined) return []
    const remove: MenuEntry = {
      label: t`Delete`,
      danger: true,
      disabled: !canDelete(),
      onSelect: () => props.actions.remove(current),
    }
    return [
      ...(props.actions.openToSide === undefined
        ? []
        : [{ label: t`Open to the side`, icon: PanelRight, onSelect: props.actions.openToSide }]),
      ...(canWrite()
        ? [
            // As the tree's menu has it: the title field takes the name.
            {
              label: t`Rename`,
              onSelect: () => requestPaneCommand(current.id, "title"),
            },
            {
              label: props.reading() ? t`Switch to editing view` : t`Switch to reading view`,
              icon: props.reading() ? PencilLine : BookOpen,
              shortcut: "Ctrl E",
              onSelect: props.actions.toggleReading,
            },
          ]
        : []),
      {
        label: t`Copy link`,
        onSelect: () => {
          void navigator.clipboard?.writeText(new URL(location.pathname, location.origin).href)
        },
      },
      { label: t`Copy as Markdown`, onSelect: () => void copyWhole(current) },
      ...exportEntries({ kind: "doc", id: current.id, title: current.title }),
      ...componentEntries(current),
      // Last, alone: never next to what the pointer reaches for.
      { type: "separator" },
      canDelete()
        ? remove
        : {
            type: "group",
            label: t`Only the creator or a manager can delete this doc`,
            entries: [remove],
          },
    ]
  }
  return (
    <div class="flex h-11 shrink-0 items-center gap-1 px-2">
      <IconButton
        label={t`Navigate back`}
        icon={ArrowLeft}
        size="sm"
        shortcut="Ctrl Alt ←"
        disabled={props.actions.back() === undefined}
        onClick={() => props.actions.back()?.()}
      />
      <IconButton
        label={t`Navigate forward`}
        icon={ArrowRight}
        size="sm"
        shortcut="Ctrl Alt →"
        disabled={props.actions.forward() === undefined}
        onClick={() => props.actions.forward()?.()}
      />
      <div class="min-w-0 flex-1" />
      <Show when={bar.people.length > 0}>
        <ul class="flex -space-x-1.5 ps-1" aria-label={t`Also here`}>
          <For each={bar.people.slice(0, 4)}>
            {(person) => (
              <li>
                <Avatar name={person.name} size="sm" grouped />
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={bar.doc !== undefined && !canWrite()}>
        <span class={badge()}>{t`Read only`}</span>
      </Show>
      <Show when={bar.onComment}>
        {(comment) => (
          <IconButton
            label={t`Comment on the selection`}
            icon={MessageSquarePlus}
            size="sm"
            shortcut="Ctrl Alt M"
            onClick={comment()}
          />
        )}
      </Show>
      <Show when={canWrite()}>
        <IconButton
          label={props.reading() ? t`Switch to editing view` : t`Switch to reading view`}
          icon={props.reading() ? PencilLine : BookOpen}
          size="sm"
          shortcut="Ctrl E"
          onClick={props.actions.toggleReading}
          onPointerEnter={() => bar.onWarmEditor?.()}
          onFocus={() => bar.onWarmEditor?.()}
        />
      </Show>
      <Show when={bar.doc}>
        {(current) => (
          <Menu
            placement="bottom-end"
            entries={entries()}
            trigger={(trigger) => (
              <IconButton
                {...trigger}
                label={t`Actions for ${current().title}`}
                icon={Ellipsis}
                size="sm"
                tooltip={false}
              />
            )}
          />
        )}
      </Show>
      <Show when={props.actions.swap}>
        {(swap) => (
          <IconButton label={t`Swap panes`} icon={ArrowLeftRight} size="sm" onClick={swap()} />
        )}
      </Show>
      <Show when={props.actions.closeSplit}>
        {(close) => <IconButton label={t`Close split`} icon={X} size="sm" onClick={close()} />}
      </Show>
    </div>
  )
}
