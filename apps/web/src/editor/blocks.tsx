/**
 * Blocks of rich text that read something besides the text, the same in the editor and in the
 * read-only renderer: task cards, files, embeds, formulas, diagrams, highlighted code and cards for
 * outside links. KaTeX, Mermaid and the code grammars load the first time one of them shows.
 */
import type { EmbedContent } from "@audit/domain/docs/schema"
import type { EntityId, TaskId } from "@audit/domain/ids"
import type { LinkTone, LinkView } from "@audit/domain/components/links"
import { badge, cx, iconButton, type Tone } from "@audit/kit/recipes.ts"
import { codeGrammar, loadGrammar, loadedGrammar } from "@audit/web-core/editor/code-highlight"
import { linkCardsQuery } from "@audit/web-core/editor/link-cards"
import { loadedKatex, loadKatex, renderMath } from "@audit/web-core/editor/math"
import { isDark, renderDiagram, type DiagramResult } from "@audit/web-core/editor/mermaid"
import { embedQuery } from "@audit/web-core/docs/queries"
import { docAnchorHref, docHref, taskPageHref } from "@audit/web-core/entity-links"
import { formatLongDay } from "@audit/web-core/time"
import { subscribeScopes } from "@audit/web-core/realtime/scopes"
import { toast } from "@audit/web-core/toast"
import { taskDetailQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { useNavigate, useRouter } from "@tanstack/solid-router"
import Copy from "lucide-solid/icons/copy"
import ExternalLink from "lucide-solid/icons/external-link"
import Lock from "lucide-solid/icons/lock"
import Paperclip from "lucide-solid/icons/paperclip"
import {
  createContext,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  Index,
  Match,
  onCleanup,
  Show,
  Switch,
  useContext,
  type Accessor,
  type JSX,
} from "solid-js"
import { Dynamic } from "solid-js/web"
import { ComponentLinkCard, linkCardOwner } from "../components/lazy-places.tsx"
import { enabledComponents } from "../components/watch.ts"
import { fromStore } from "../lib/reactive.ts"
import { hasScreen } from "../shell/nav.ts"
import { TaskRef } from "../tasks/task-ref.tsx"
import { MentionChip, RichTextScopeContext } from "./chips.tsx"

const CARD = "flex min-w-0 items-center gap-2 rounded-lg bg-surface px-3 py-2 ring-1 ring-line"

/** A task embedded as a card: its reference, title and due date, read live. */
export const TaskEmbedCard = (props: { readonly taskId: string }) => {
  const scope = useContext(RichTextScopeContext)
  const router = useRouter()
  const navigate = useNavigate()
  const task = useQuery(() => ({
    ...taskDetailQuery(props.taskId as TaskId),
    enabled: props.taskId !== "",
  }))
  // Its changes reach only `entity:<taskId>`; read once it resolved, so a pending read never suspends.
  createEffect(() => {
    if (scope.docId !== null && !task.isPending && task.data !== undefined)
      onCleanup(subscribeScopes([`entity:${props.taskId}`]))
  })
  return (
    <div data-block-card="" class={CARD}>
      <Switch
        fallback={
          <span class="flex items-center gap-1.5 text-fg-subtle">
            <Lock size={14} aria-hidden="true" />
            {t`Restricted item`}
          </span>
        }
      >
        <Match when={task.isPending}>
          <span class="text-fg-subtle">…</span>
        </Match>
        <Match when={task.data}>
          {(data) => {
            const href = () =>
              taskPageHref({
                id: data().id,
                projectSlug: data().projectSlug,
                number: data().number,
              })
            return (
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="flex min-w-0 items-baseline gap-2">
                  <TaskRef
                    slug={data().projectSlug}
                    number={data().number}
                    within={scope.within}
                    class="shrink-0 text-sm text-fg-subtle"
                  />
                  <Show
                    when={hasScreen(router, href())}
                    fallback={
                      <span class="truncate font-medium" dir="auto">
                        {data().title}
                      </span>
                    }
                  >
                    <a
                      href={href()}
                      class="rich-link truncate font-medium"
                      dir="auto"
                      onClick={(event) => {
                        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey)
                          return
                        event.preventDefault()
                        void navigate({ to: href() })
                      }}
                    >
                      {data().title}
                    </a>
                  </Show>
                </span>
                <span class="text-sm text-fg-subtle">
                  {data().dueAt === null
                    ? t`No due date`
                    : t`Due ${formatLongDay(data().dueAt as Date)}`}
                </span>
              </span>
            )
          }}
        </Match>
      </Switch>
    </div>
  )
}

const formatSize = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1048576).toFixed(1)} MB`

/** A stored file, downloaded from `/files/<id>`, with its size when known. */
export const FileAttachmentCard = (props: {
  readonly fileId: string
  readonly name: string
  readonly size: number
}) => (
  <div data-block-card="" class={CARD}>
    <Paperclip size={14} aria-hidden="true" class="shrink-0 text-fg-subtle" />
    <a
      href={`/files/${encodeURIComponent(props.fileId)}`}
      download={props.name}
      class="rich-link min-w-0 truncate"
      dir="auto"
    >
      {props.name === "" ? t`Attachment` : props.name}
    </a>
    <Show when={props.size > 0}>
      <span class="shrink-0 text-sm text-fg-subtle">{formatSize(props.size)}</span>
    </Show>
  </div>
)

/**
 * The latest `load(input())`, `undefined` until the first arrives. Not a resource: a resource read
 * before it resolves suspends the nearest `Suspense`, which would take the whole editor (and the
 * formula field being typed in) off the page while KaTeX or a grammar loads.
 */
const createLoaded = <Input, Value>(
  input: () => Input,
  load: (input: Input) => Value | Promise<Value>,
): Accessor<Value | undefined> => {
  const [value, setValue] = createSignal<Value>()
  let latest = 0
  createComputed(() => {
    const result = load(input())
    const run = ++latest
    if (!(result instanceof Promise)) setValue(() => result)
    else
      result.then(
        (loaded) => {
          if (run === latest) setValue(() => loaded)
        },
        () => undefined,
      )
  })
  return value
}

/** A formula: its TeX until KaTeX arrives; a formula that does not parse shows the error in place. */
export const MathTex = (props: { readonly latex: string; readonly display: boolean }) => {
  const katex = createLoaded(
    () => true,
    () => loadedKatex() ?? loadKatex(),
  )
  const result = createMemo(() => {
    const loaded = katex()
    return loaded === undefined ? null : renderMath(loaded, props.latex, props.display)
  })
  const tag = () => (props.display ? "div" : "span")
  const kind = () => (props.display ? "math-block" : "math-inline")
  return (
    <Switch>
      <Match when={result() === null}>
        <Dynamic component={tag()} class={cx(kind(), "math-source")}>
          {props.latex}
        </Dynamic>
      </Match>
      <Match when={result()} keyed>
        {(rendered) =>
          "html" in rendered ? (
            // KaTeX's own markup with `trust: false`: every character of the source is escaped.
            // oxlint-disable-next-line solid/no-innerhtml
            <Dynamic component={tag()} class={kind()} innerHTML={rendered.html} />
          ) : (
            <Dynamic
              component={tag()}
              class={cx(kind(), "math-source")}
              data-math-error=""
              title={rendered.error}
            >
              {props.latex}
              <Show when={props.display}>
                <span class="math-error-message">{rendered.error}</span>
              </Show>
            </Dynamic>
          )
        }
      </Match>
    </Switch>
  )
}

/**
 * A Mermaid diagram, read-only: sanitised SVG (no script, link, foreign object or loaded image),
 * else its source and the error.
 */
export const MermaidDiagram = (props: { readonly source: string }) => {
  const diagram = createLoaded(
    () => props.source,
    (source): Promise<DiagramResult> => renderDiagram(source, isDark()),
  )
  return (
    <div class="mermaid-preview">
      <Show
        when={diagram()}
        keyed
        fallback={
          <pre>
            <code>{props.source}</code>
          </pre>
        }
      >
        {(result) =>
          "svg" in result ? (
            // Sanitised and hardened SVG (`renderDiagram`): no script, link, foreign object or image.
            // oxlint-disable-next-line solid/no-innerhtml
            <div class="mermaid-diagram" innerHTML={result.svg} />
          ) : (
            <>
              <pre>
                <code>{props.source}</code>
              </pre>
              <p class="mermaid-error-message">{result.error}</p>
            </>
          )
        }
      </Show>
    </div>
  )
}

/** Copies a code block's text, saying so. */
export const copyCode = (code: string) =>
  navigator.clipboard.writeText(code).then(
    () => toast({ title: t`Code copied`, tone: "success" }),
    () => toast({ title: t`Could not copy`, tone: "error" }),
  )

/**
 * A code block, coloured once its language's grammar has loaded, under a bar with its language and
 * Copy, as the editor draws it (`code-bar.ts`).
 */
export const CodeView = (props: { readonly language: string; readonly code: string }) => {
  const grammar = () => codeGrammar(props.language)
  const colourer = createLoaded(grammar, (name) =>
    name === null ? null : (loadedGrammar(name) ?? loadGrammar(name)),
  )
  const parts = createMemo(() => {
    const loaded = colourer()
    if (loaded === undefined || loaded === null) return null
    const runs: Array<{ text: string; classes: string }> = []
    let at = 0
    for (const token of loaded(props.code)) {
      if (token.from > at) runs.push({ text: props.code.slice(at, token.from), classes: "" })
      runs.push({ text: props.code.slice(token.from, token.to), classes: token.classes })
      at = token.to
    }
    if (at < props.code.length) runs.push({ text: props.code.slice(at), classes: "" })
    return runs
  })
  return (
    <pre>
      <span class="rich-code-bar" data-language={props.language}>
        <button
          type="button"
          class={iconButton("ghost", "sm")}
          aria-label={t`Copy code`}
          title={t`Copy code`}
          onClick={() => void copyCode(props.code)}
        >
          <Copy size={14} aria-hidden="true" />
        </button>
      </span>
      <code class={props.language === "" ? undefined : `language-${props.language}`}>
        <Show when={parts()} fallback={props.code}>
          {(list) => (
            <For each={list()}>
              {(part) =>
                part.classes === "" ? part.text : <span class={part.classes}>{part.text}</span>
              }
            </For>
          )}
        </Show>
      </code>
    </pre>
  )
}

/** Embeds inside embeds render this deep; a deeper one shows a link to its target. */
export const MAX_EMBED_DEPTH = 3

/** The docs shown on the way to this point, to catch an embed that contains itself. */
const EmbedTrailContext = createContext<{
  readonly docs: ReadonlyArray<string>
  readonly depth: number
}>({ docs: [], depth: 0 })

/** Names the doc whose text renders inside, so an embed of it is caught as a loop. */
export const EmbedScope = (props: {
  readonly docId: string | null
  readonly children: JSX.Element
}) => (
  <EmbedTrailContext.Provider value={{ docs: props.docId === null ? [] : [props.docId], depth: 0 }}>
    {props.children}
  </EmbedTrailContext.Provider>
)

const Notice = (props: { readonly children: JSX.Element }) => (
  <div data-embed="" data-embed-notice="">
    {props.children}
  </div>
)

const ENTITY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A `![[…]]` embed, read-only: a doc (or a heading's section or a block of it) through `renderDoc`,
 * or a card for tasks, files, people, channels and events. Hidden or missing targets read
 * "Restricted item" without their stored title.
 */
export const EmbedBlock = (props: {
  readonly targetId: string | null
  readonly targetType: string
  readonly anchor: string | null
  readonly title: string
  readonly renderDoc: (doc: unknown) => JSX.Element
}) => {
  const trail = useContext(EmbedTrailContext)
  const router = useRouter()
  const navigate = useNavigate()
  const id = () =>
    props.targetId !== null && ENTITY_ID.test(props.targetId) ? props.targetId : null
  const loop = () => id() !== null && trail.docs.includes(id()!)
  const tooDeep = trail.depth + 1 > MAX_EMBED_DEPTH
  const embed = useQuery(() => ({
    ...embedQuery((id() ?? "") as EntityId, props.anchor),
    enabled: id() !== null && !loop() && !tooDeep,
  }))
  // Edits of an embedded doc reach only `entity:<docId>` subscribers. A memo, so a refetched embed
  // does not restart the connection.
  const followed = createMemo(() =>
    !embed.isPending && embed.data?._tag === "DocEmbed" ? embed.data.targetId : null,
  )
  createEffect(() => {
    const target = followed()
    if (target !== null) onCleanup(subscribeScopes([`entity:${target}`]))
  })
  const docLink = (data: Extract<EmbedContent, { _tag: "DocEmbed" }>) => {
    const href =
      data.anchor === null
        ? docHref(data.targetId, data.projectSlug)
        : docAnchorHref(data.targetId, data.projectSlug, data.anchor)
    const label = data.heading === null ? data.title : `${data.title} › ${data.heading}`
    return hasScreen(router, href) ? (
      <a
        href={href}
        class="rich-link"
        onClick={(event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
          event.preventDefault()
          void navigate({ to: href })
        }}
      >
        {label}
      </a>
    ) : (
      <span class="font-medium">{label}</span>
    )
  }
  return (
    <Switch
      fallback={
        <Notice>
          <Lock size={12} aria-hidden="true" class="me-1 inline" />
          {t`Restricted item`}
        </Notice>
      }
    >
      <Match when={props.targetId === null}>
        <Notice>{t`Not found: ${props.title}`}</Notice>
      </Match>
      <Match when={loop() || tooDeep}>
        <Notice>
          {loop() ? t`This embed contains itself.` : t`Embeds stop at three levels.`}{" "}
          <MentionChip id={id() ?? ""} type={props.targetType} label="…" />
        </Notice>
      </Match>
      <Match when={id() !== null && embed.isPending}>
        <Notice>{t`Loading…`}</Notice>
      </Match>
      <Match when={id() !== null && embed.isError}>
        <Notice>{t`The embed could not be loaded.`}</Notice>
      </Match>
      <Match when={embed.data?._tag === "DocEmbed" ? embed.data : undefined} keyed>
        {(doc) => {
          return (
            <div data-embed="" data-target-id={doc.targetId}>
              <div data-embed-header="">{docLink(doc)}</div>
              <Show
                when={doc.content}
                fallback={<p data-embed-notice="">{t`This section is no longer in the doc.`}</p>}
              >
                {(content) => (
                  <EmbedTrailContext.Provider
                    value={{ docs: [...trail.docs, doc.targetId], depth: trail.depth + 1 }}
                  >
                    {props.renderDoc(content())}
                  </EmbedTrailContext.Provider>
                )}
              </Show>
            </div>
          )
        }}
      </Match>
      <Match when={embed.data?._tag === "EntityEmbed" ? embed.data : undefined} keyed>
        {(entity) => {
          return (
            <Switch
              fallback={
                <div data-embed="" data-embed-card="">
                  <MentionChip id={entity.targetId} type={entity.type} label={entity.title} />
                </div>
              }
            >
              <Match when={entity.type === "task"}>
                <TaskEmbedCard taskId={entity.targetId} />
              </Match>
              <Match when={entity.type === "file" && entity.mime?.startsWith("image/") === true}>
                <img
                  data-embed-image=""
                  src={`/files/${encodeURIComponent(entity.targetId)}`}
                  alt={entity.title}
                  loading="lazy"
                />
              </Match>
              <Match when={entity.type === "file"}>
                <FileAttachmentCard fileId={entity.targetId} name={entity.title} size={0} />
              </Match>
            </Switch>
          )
        }}
      </Match>
    </Switch>
  )
}

/** A link card's status in the kit's tones. */
const LINK_TONES: Readonly<Record<LinkTone, Tone>> = {
  open: "info",
  progress: "info",
  done: "success",
  closed: "neutral",
  draft: "neutral",
  danger: "danger",
  neutral: "neutral",
}

const visibleCard = (view: LinkView) => (view.state === "visible" ? view.card : undefined)

/**
 * Cards for the outside addresses of a text, under it, where a link provider recognises them. A
 * component that draws its own cards gets every answer (a card, nothing, connect) in the form the
 * text asks for; others show visible cards only.
 */
export const LinkCards = (props: {
  readonly addresses: ReadonlyArray<string>
  readonly variant?: "card" | "inline"
}) => {
  const cards = useQuery(() => ({
    ...linkCardsQuery(props.addresses),
    enabled: props.addresses.length > 0,
  }))
  const components = fromStore(enabledComponents)
  // Data read while on its way suspends the nearest `Suspense`: in a conversation that took the
  // whole page out of the document while the cards were asked for, and the list lost its place.
  const shown = createMemo(() =>
    (cards.isPending ? [] : (cards.data ?? [])).flatMap((preview) => {
      const drawn = linkCardOwner(components(), preview.key)
      return drawn !== null || preview.view.state === "visible" ? [{ preview, drawn }] : []
    }),
  )
  return (
    <Show when={shown().length > 0}>
      <ul
        aria-label={t`Link previews`}
        class={cx("mt-2 flex flex-col", props.variant === "inline" ? "gap-1" : "gap-2")}
      >
        {/* By position: a new answer for the same address updates its card instead of drawing it again. */}
        <Index each={shown()}>
          {(entry) => (
            <Show
              when={entry().drawn === null && visibleCard(entry().preview.view)}
              fallback={
                <Show when={entry().drawn}>
                  {(owner) => (
                    <li>
                      <ComponentLinkCard
                        componentId={owner().componentId}
                        link={owner().link}
                        url={entry().preview.url}
                        linkKey={entry().preview.key}
                        view={entry().preview.view}
                        variant={props.variant ?? "card"}
                      />
                    </li>
                  )}
                </Show>
              }
            >
              {(card) => (
                <li class={cx(CARD, "items-start")}>
                  <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span class="flex min-w-0 items-center gap-2">
                      <a
                        href={card().url}
                        target="_blank"
                        rel="noopener noreferrer"
                        class="rich-link min-w-0 truncate font-medium"
                        dir="auto"
                      >
                        {card().title}
                      </a>
                      <ExternalLink size={12} aria-hidden="true" class="shrink-0 text-fg-subtle" />
                      <Show when={card().status}>
                        {(status) => (
                          <span class={badge(LINK_TONES[status().tone])}>{status().label}</span>
                        )}
                      </Show>
                    </span>
                    <span class="truncate text-sm text-fg-subtle" dir="auto">
                      {[card().kind, card().subtitle]
                        .filter((part) => part !== undefined)
                        .join(" · ")}
                    </span>
                    <Show when={(card().fields?.length ?? 0) > 0}>
                      <dl class="flex flex-wrap gap-x-4 text-sm">
                        <For each={card().fields?.slice(0, 4)}>
                          {(field) => (
                            <span class="flex gap-1">
                              <dt class="text-fg-subtle">{field.label}</dt>
                              <dd dir="auto">{field.value}</dd>
                            </span>
                          )}
                        </For>
                      </dl>
                    </Show>
                  </span>
                </li>
              )}
            </Show>
          )}
        </Index>
      </ul>
    </Show>
  )
}
