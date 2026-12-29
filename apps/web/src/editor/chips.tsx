/**
 * Inline references in rich text, the same in the editor and in the read-only renderer: mentions,
 * wikilinks and tags. A reference resolves live with the reader's access: a link when its target
 * has a page here, a lock and "Restricted item" when hidden or missing (never the title stored in
 * the text), struck through when deleted. No TipTap here: reading text never loads the editor.
 */
import type { EntityRef } from "@audit/domain/docs/schema"
import type { DocId, EntityId } from "@audit/domain/ids"
import { displayTaskRef } from "@audit/domain/projects/refs"
import { cx } from "@audit/kit/recipes.ts"
import { Button } from "@audit/kit/button"
import type { TriggerRender } from "@audit/kit/polymorphic.ts"
import { Popover } from "@audit/kit/popover"
import { callApi } from "@audit/web-core/api"
import { anchorsQuery, entityRefQuery } from "@audit/web-core/docs/queries"
import { docAnchorHref, entityHref } from "@audit/web-core/entity-links"
import { linkedEntityScope, subscribeScopes } from "@audit/web-core/realtime/scopes"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { useNavigate, useRouter } from "@tanstack/solid-router"
import AtSign from "lucide-solid/icons/at-sign"
import Calendar from "lucide-solid/icons/calendar"
import CircleCheck from "lucide-solid/icons/circle-check"
import FileText from "lucide-solid/icons/file-text"
import Folder from "lucide-solid/icons/folder"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import Hash from "lucide-solid/icons/hash"
import Lock from "lucide-solid/icons/lock"
import MessageSquare from "lucide-solid/icons/message-square"
import Paperclip from "lucide-solid/icons/paperclip"
import Users from "lucide-solid/icons/users"
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  Match,
  onCleanup,
  Show,
  Switch,
  useContext,
  type JSX,
} from "solid-js"
import { Dynamic } from "solid-js/web"
import { hasScreen } from "../shell/nav.ts"
import { Previewed, type PreviewTarget } from "./link-preview.tsx"

/** Where rich text is shown: the doc it belongs to, the project around it, what the reader may do. */
export interface RichTextScope {
  /** The doc whose text this is; `null` for task descriptions, comments and chat. */
  readonly docId: string | null
  /** The project the text sits in (its slug): its tasks read `#34`, others `engineering#34`. */
  readonly within: string | null
  /** The reader may write the doc: an unresolved link offers to create its doc. */
  readonly canResolve: boolean
}

export const RichTextScopeContext = createContext<RichTextScope>({
  docId: null,
  within: null,
  canResolve: false,
})

const ICONS: Readonly<Record<string, typeof FileText>> = {
  task: CircleCheck,
  project: FolderKanban,
  board: FolderKanban,
  channel: Hash,
  message: MessageSquare,
  event: Calendar,
  user: AtSign,
  team: Users,
  folder: Folder,
  file: Paperclip,
}

const CHIP =
  "inline-flex max-w-full items-baseline gap-1 rounded-sm bg-tint px-1 align-baseline font-medium text-link"
const DIMMED = "inline-flex max-w-full items-baseline gap-1 rounded-sm bg-tint px-1 text-fg-subtle"

/** A plain left click; modified clicks keep the browser's own behaviour (new tab, window). */
const plainClick = (event: MouseEvent) =>
  event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)

/** The name a reference shows: a task by its title, else the target's title. */
const refTitle = (ref: EntityRef) => ref.title ?? ref.ref ?? ""

/** A task's reference beside its title: `#34` in its own project, `engineering#34` elsewhere. */
const taskRefOf = (ref: EntityRef, within: string | null) =>
  ref.type === "task" && ref.projectSlug !== undefined && ref.number !== undefined
    ? displayTaskRef(ref.projectSlug, ref.number, within)
    : null

/** The preview a link to `target` shows: docs (at `anchor`) and tasks have one. */
const previewOf = (target: EntityRef, anchor: string | null): PreviewTarget | null =>
  target.type === "doc"
    ? { type: "doc", id: target.id, anchor }
    : target.type === "task"
      ? { type: "task", id: target.id }
      : null

/**
 * An in-app link that navigates inside the app on a plain click; a doc or a task shows its preview
 * on hover or focus.
 */
const AppLink = (props: {
  readonly href: string
  readonly class: string
  readonly children: JSX.Element
  readonly onPlainClick?: (event: MouseEvent) => void
  readonly preview?: PreviewTarget | null
}) => {
  const navigate = useNavigate()
  const scope = useContext(RichTextScopeContext)
  const link: TriggerRender = (trigger) => (
    <a
      {...trigger}
      href={props.href}
      class={cx(props.class, "underline-offset-2 hover:underline")}
      data-link-chip=""
      onClick={(event) => {
        if (!plainClick(event)) return
        event.preventDefault()
        if (props.onPlainClick !== undefined) props.onPlainClick(event)
        else void navigate({ to: props.href })
      }}
    >
      {props.children}
    </a>
  )
  return <Previewed target={props.preview ?? null} within={scope.within} link={link} />
}

/**
 * Keeps the target of a chip in a note current while it shows: the connection follows its scope,
 * since task and channel renames reach only their own subscribers.
 */
const followLinked = (ref: () => EntityRef | null | undefined) => {
  const scope = useContext(RichTextScopeContext)
  // A memo: a refetched target keeps its scope and must not restart the connection.
  const followed = createMemo(() => linkedEntityScope(ref(), scope.docId !== null))
  createEffect(() => {
    const live = followed()
    if (live !== null) onCleanup(subscribeScopes([live]))
  })
}

const Restricted = () => (
  <span class={DIMMED} data-link-chip="" data-restricted="">
    <Lock size={12} aria-hidden="true" class="self-center" />
    {t`Restricted item`}
  </span>
)

/** A resolved target: its icon and name, linked when it has a page here. */
const Resolved = (props: {
  // Not `ref`: Solid reads a `ref` prop as an element ref, never as data.
  readonly target: EntityRef
  readonly label: string
  readonly type: string
}) => {
  const router = useRouter()
  const href = () => {
    const path = entityHref(props.target)
    return path !== undefined && hasScreen(router, path) ? path : undefined
  }
  const content = () => (
    <>
      {/* A mention of a person reads `@Name`: the @ icon would say it twice. */}
      <Show when={!props.label.startsWith("@")}>
        <Dynamic
          component={ICONS[props.target.type ?? props.type] ?? FileText}
          size={12}
          aria-hidden="true"
          class="shrink-0 self-center"
        />
      </Show>
      <span class="min-w-0 truncate" dir="auto">
        {props.label}
      </span>
    </>
  )
  return (
    <Show
      when={href()}
      fallback={
        <span class={CHIP} data-link-chip="">
          {content()}
        </span>
      }
    >
      {(path) => (
        <AppLink href={path()} class={CHIP} preview={previewOf(props.target, null)}>
          {content()}
        </AppLink>
      )}
    </Show>
  )
}

/** A `mention` node: a person, team, task, doc, thread, channel or event. */
export const MentionChip = (props: {
  readonly id: string
  readonly type: string
  readonly label: string
}) => {
  const scope = useContext(RichTextScopeContext)
  const ref = useQuery(() => ({
    ...entityRefQuery(props.id as EntityId),
    enabled: props.id !== "",
  }))
  followLinked(() => (ref.isPending ? undefined : ref.data))
  return (
    <Switch fallback={<Restricted />}>
      <Match when={ref.isPending}>
        <span class={DIMMED} data-link-chip="" aria-busy="true">
          @{props.label}
        </span>
      </Match>
      <Match when={ref.data?.deleted === true}>
        <span class={cx(DIMMED, "line-through")} data-link-chip="">
          {t`Deleted item`}
        </span>
      </Match>
      <Match when={ref.data !== null && ref.data !== undefined && !ref.data.restricted && ref.data}>
        {(live) => (
          <Resolved
            target={live()}
            type={props.type}
            label={
              live().type === "user"
                ? `@${refTitle(live())}`
                : [taskRefOf(live(), scope.within), refTitle(live())]
                    .filter((part) => part !== null && part !== "")
                    .join(" ")
            }
          />
        )}
      </Match>
    </Switch>
  )
}

/** A wikilink node's attributes. */
export interface WikilinkAttrs {
  readonly targetType: string
  readonly targetId: string | null
  readonly anchor: string | null
  readonly alias: string | null
  readonly title: string
}

/** The text after `›` for a heading anchor of a doc: its live text, else the anchor itself. */
const useAnchorText = (docId: () => string | null, anchor: () => string | null) => {
  const anchors = useQuery(() => ({
    ...anchorsQuery((docId() ?? "") as DocId),
    enabled: docId() !== null && anchor() !== null && !anchor()!.startsWith("^"),
  }))
  return () => {
    const wanted = anchor()
    if (wanted === null) return null
    const id = wanted.startsWith("^") ? wanted.slice(1) : wanted
    // Data read while on its way suspends the nearest `Suspense`: the anchor shows until it is in.
    const found = anchors.isPending ? undefined : anchors.data?.find((row) => row.anchorId === id)
    return found === undefined || found.text === "" ? wanted : found.text
  }
}

/** Scrolls the text the chip sits in to the block `anchor` names. */
const scrollInPlace = (from: HTMLElement, anchor: string | null) => {
  if (anchor === null) return
  const id = anchor.startsWith("^") ? anchor.slice(1) : anchor
  const root = from.closest(".rich-text") ?? document
  root.querySelector(`[id="${CSS.escape(id)}"], [data-id="${CSS.escape(id)}"]`)?.scrollIntoView({
    block: "start",
  })
}

/** A `[[wikilink]]`: resolved to its target, unresolved (dimmed), or to a place in this doc. */
export const WikilinkChip = (props: { readonly attrs: WikilinkAttrs }) => {
  const scope = useContext(RichTextScopeContext)
  return (
    <Switch fallback={<ResolvedWikilink attrs={props.attrs} />}>
      <Match when={props.attrs.targetId === null && props.attrs.title === ""}>
        <SameDocLink attrs={props.attrs} docId={scope.docId} />
      </Match>
      <Match when={props.attrs.targetId === null}>
        <UnresolvedWikilink attrs={props.attrs} />
      </Match>
    </Switch>
  )
}

const SameDocLink = (props: { readonly attrs: WikilinkAttrs; readonly docId: string | null }) => {
  const text = useAnchorText(
    () => props.docId,
    () => props.attrs.anchor,
  )
  return (
    <a
      href={`#${props.attrs.anchor ?? ""}`}
      class={cx(CHIP, "underline-offset-2 hover:underline")}
      data-link-chip=""
      onClick={(event) => {
        event.preventDefault()
        scrollInPlace(event.currentTarget, props.attrs.anchor)
      }}
    >
      <span class="min-w-0 truncate" dir="auto">
        {props.attrs.alias ?? `› ${text() ?? ""}`}
      </span>
    </a>
  )
}

const ResolvedWikilink = (props: { readonly attrs: WikilinkAttrs }) => {
  const scope = useContext(RichTextScopeContext)
  const router = useRouter()
  const ref = useQuery(() => entityRefQuery(props.attrs.targetId as EntityId))
  // Not read while pending: that would suspend the nearest `Suspense` (in an editor, the editor).
  const live = () =>
    !ref.isPending && ref.data !== undefined && ref.data !== null && !ref.data.restricted
      ? ref.data
      : undefined
  followLinked(live)
  const isDoc = () => (live()?.type ?? props.attrs.targetType) === "doc"
  const anchorText = useAnchorText(
    () => (live() !== undefined && isDoc() ? props.attrs.targetId : null),
    () => props.attrs.anchor,
  )
  const label = (target: EntityRef) => {
    if (props.attrs.alias !== null) return props.attrs.alias
    // A task as its mention shows it: its reference beside its title.
    const name = [taskRefOf(target, scope.within), refTitle(target)]
      .filter((part) => part !== null && part !== "")
      .join(" ")
    const anchor = anchorText()
    return anchor === null ? name : `${name} › ${anchor}`
  }
  const href = (target: EntityRef) => {
    const base = entityHref(target)
    const path =
      base !== undefined && isDoc() && props.attrs.anchor !== null
        ? docAnchorHref(target.id, target.projectSlug ?? null, props.attrs.anchor)
        : base
    return path !== undefined && hasScreen(router, path) ? path : undefined
  }
  return (
    <Switch fallback={<Restricted />}>
      <Match when={ref.isPending}>
        <span class={DIMMED} data-link-chip="" aria-busy="true">
          {props.attrs.alias ?? "…"}
        </span>
      </Match>
      <Match when={live()?.deleted === true}>
        <span class={cx(DIMMED, "line-through")} data-link-chip="">
          {props.attrs.alias ?? t`Deleted item`}
        </span>
      </Match>
      <Match when={live()}>
        {(target) => (
          <Show
            when={href(target())}
            fallback={
              <Resolved
                target={{ ...target(), href: undefined }}
                type={props.attrs.targetType}
                label={label(target())}
              />
            }
          >
            {(path) => (
              <AppLink
                href={path()}
                class={CHIP}
                preview={previewOf(target(), props.attrs.anchor)}
                onPlainClick={
                  target().id === scope.docId
                    ? (event) =>
                        scrollInPlace(event.currentTarget as HTMLElement, props.attrs.anchor)
                    : undefined
                }
              >
                <Dynamic
                  component={ICONS[target().type ?? props.attrs.targetType] ?? FileText}
                  size={12}
                  aria-hidden="true"
                  class="shrink-0 self-center"
                />
                <span class="min-w-0 truncate" dir="auto">
                  {label(target())}
                </span>
              </AppLink>
            )}
          </Show>
        )}
      </Match>
    </Switch>
  )
}

/** A link to a doc that does not exist yet; in a doc its reader may write, a click creates it. */
const UnresolvedWikilink = (props: { readonly attrs: WikilinkAttrs }) => {
  const scope = useContext(RichTextScopeContext)
  const [open, setOpen] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const label = () =>
    props.attrs.alias ??
    (props.attrs.anchor === null
      ? props.attrs.title
      : `${props.attrs.title} › ${props.attrs.anchor}`)
  const create = async (docId: string) => {
    setBusy(true)
    try {
      await callApi((api) =>
        api.docs.resolveLink({
          params: { docId: docId as DocId },
          payload: { title: props.attrs.title },
        }),
      )
      setOpen(false)
    } catch {
      toast({ tone: "error", title: t`Could not create the doc` })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Show
      when={scope.canResolve && props.attrs.targetType === "doc" && scope.docId}
      fallback={
        <span class={DIMMED} data-link-chip="" data-unresolved="" title={t`Not created yet`}>
          {label()}
        </span>
      }
    >
      {(docId) => (
        <Popover
          open={open()}
          onOpenChange={setOpen}
          label={t`Not created yet`}
          trigger={(trigger) => (
            <button
              {...trigger}
              type="button"
              class={cx(DIMMED, "cursor-pointer")}
              data-link-chip=""
              data-unresolved=""
              title={t`Not created yet`}
            >
              {label()}
            </button>
          )}
        >
          <Button size="sm" loading={busy()} onClick={() => void create(docId())}>
            {t`Create “${props.attrs.title}”`}
          </Button>
        </Popover>
      )}
    </Show>
  )
}

/** A `#tag`: opens the tag's view where there is one. */
export const TagChip = (props: { readonly path: string }) => {
  const router = useRouter()
  const href = () => `/tags?tag=${encodeURIComponent(props.path)}`
  return (
    <Show
      when={hasScreen(router, href())}
      fallback={
        <span data-tag="" data-path={props.path}>
          #{props.path}
        </span>
      }
    >
      <AppLink href={href()} class="">
        <span data-tag="" data-path={props.path}>
          #{props.path}
        </span>
      </AppLink>
    </Show>
  )
}
