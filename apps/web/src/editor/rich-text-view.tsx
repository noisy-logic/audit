/**
 * Stored rich text (ProseMirror JSON) shown read-only: every node the editor writes, in the
 * editor's own markup, so saved text looks as it did while written. Plain DOM, no editor: reading a
 * task, a comment or a message never downloads TipTap. `doc` is the whole dialect (descriptions,
 * docs, previews); `compact` is the chat subset with a tighter rhythm, where an embed reads as a
 * link and a diagram stays code.
 */
import { bareLinks } from "@audit/editor/autolink"
import { attr, childrenOf, isJsonNode, stringAttr, type JsonNode } from "@audit/editor/json"
import { cx } from "@audit/kit/recipes.ts"
import { externalAddresses } from "@audit/web-core/editor/link-cards"
import { followLink, linkTarget } from "@audit/web-core/links"
import { t } from "@lingui/core/macro"
import { useNavigate } from "@tanstack/solid-router"
import {
  createContext,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  Show,
  untrack,
  useContext,
  type JSX,
} from "solid-js"
import { insert } from "solid-js/web"
import {
  CodeView,
  EmbedBlock,
  FileAttachmentCard,
  LinkCards,
  MathTex,
  MermaidDiagram,
  TaskEmbedCard,
} from "./blocks.tsx"
import { MentionChip, TagChip, WikilinkChip } from "./chips.tsx"
import { ComponentBlockView } from "./component-block-view.tsx"
import { ChipMenu, DocRendererContext } from "./link-preview.tsx"
import "./rich-text.css"

export type RichTextVariant = "doc" | "compact"

/** Images may only show stored files served by the files route; the server keeps no other. */
const STORED_FILE_SRC = /^\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A link mark: app routes navigate inside the app, other sites open in a new tab, unsafe ones are text. */
const RichLink = (props: { readonly href: string; readonly children: JSX.Element }) => {
  const navigate = useNavigate()
  const target = () => linkTarget(props.href)
  return (
    <Show when={target()} keyed fallback={props.children}>
      {(link) =>
        link.kind === "external" ? (
          <a
            href={link.href}
            class="rich-link"
            target={link.newTab ? "_blank" : undefined}
            rel={link.newTab ? "noopener noreferrer" : undefined}
          >
            {props.children}
          </a>
        ) : (
          <a
            href={link.kind === "app" ? link.path : link.href}
            class="rich-link"
            onClick={(event) => {
              const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
              if (link.kind !== "app" || event.button !== 0 || modified) return
              event.preventDefault()
              followLink(link, (path) => void navigate({ to: path }))
            }}
          >
            {props.children}
          </a>
        )
      }
    </Show>
  )
}

const MARK_TAGS: Readonly<Record<string, string>> = {
  bold: "strong",
  italic: "em",
  strike: "s",
  underline: "u",
  code: "code",
  highlight: "mark",
}

/** `text` in the elements of `marks` (bold, code…), the first mark outermost. */
const styledText = (text: string, marks: NonNullable<JsonNode["marks"]>): JSX.Element => {
  let styled: JSX.Element = text
  for (let index = marks.length - 1; index >= 0; index--) {
    const mark = marks[index]
    // An open comment is drawn as the editor highlights it (`editor/comments-anchor`).
    const tag = mark?.type === "comment" ? "span" : MARK_TAGS[mark?.type ?? ""]
    if (tag === undefined) continue
    const element = document.createElement(tag)
    if (mark?.type === "comment") {
      element.className = "rounded-sm bg-warning-tint"
      element.dataset["commentId"] = String(mark.attrs?.["id"] ?? "")
    }
    element.append(styled as Node | string)
    styled = element
  }
  return styled
}

/**
 * A web address written out, with a place to break after each `/`, `?`, `&` and `#`: a long one
 * wraps between its parts instead of inside a word (`onboardin` / `g`).
 */
const addressText = (text: string): JSX.Element =>
  text
    .split(/(?<=[/?&#])/)
    .flatMap((part, index) => (index === 0 ? [part] : [document.createElement("wbr"), part]))

/** A link's text: an address written out breaks between its parts, other text as it is. */
const linkText = (text: string, marks: NonNullable<JsonNode["marks"]>): JSX.Element =>
  marks.every((mark) => mark.type === "link") && /^https?:\/\/\S+$/i.test(text)
    ? addressText(text)
    : styledText(text, marks)

/**
 * Text in its marks, the link outermost so the whole styled run is one link. A bare web address
 * outside code is a link too, as GitHub reads it; the stored text stays as written. Built once:
 * stored text never changes in place (an edit brings new nodes), so nothing here follows anything.
 */
const renderText = (node: JsonNode): JSX.Element => {
  const marks = node.marks ?? []
  const text = node.text ?? ""
  const href = marks.find((mark) => mark.type === "link")?.attrs?.["href"]
  if (typeof href === "string") return <RichLink href={href}>{linkText(text, marks)}</RichLink>
  const links = marks.some((mark) => mark.type === "code") ? [] : bareLinks(text)
  if (links.length === 0) return styledText(text, marks)
  const parts: JSX.Element[] = []
  let at = 0
  for (const link of links) {
    if (link.from > at) parts.push(styledText(text.slice(at, link.from), marks))
    parts.push(
      <RichLink href={link.href}>{linkText(text.slice(link.from, link.to), marks)}</RichLink>,
    )
    at = link.to
  }
  if (at < text.length) parts.push(styledText(text.slice(at), marks))
  return parts
}

const hasText = (node: JsonNode): boolean =>
  node.text === undefined ? childrenOf(node).some(hasText) : node.text.trim() !== ""

/**
 * A checklist item in the editor's markup; its read-only box is named by the item's text, or says
 * the item is empty (a template's blank line), so it is never nameless.
 */
const renderTaskItem = (node: JsonNode, variant: RichTextVariant): JSX.Element => {
  const id = createUniqueId()
  const checked = attr(node, "checked") === true
  const children = renderNodes(childrenOf(node), variant)
  const named = hasText(node)
  return (
    <li data-type="taskItem" data-checked={checked ? "true" : "false"}>
      <span data-task-check="">
        <input
          type="checkbox"
          checked={checked}
          disabled
          aria-labelledby={named ? id : undefined}
          aria-label={named ? undefined : t`Empty checklist item`}
        />
      </span>
      <div id={id}>{children}</div>
    </li>
  )
}

const cellSpan = (node: JsonNode, name: string) => {
  const value = attr(node, name)
  return typeof value === "number" && Number.isInteger(value) && value > 1 ? value : undefined
}

const renderNodes = (nodes: ReadonlyArray<JsonNode>, variant: RichTextVariant): JSX.Element =>
  nodes.map((node) => renderNode(node, variant))

/**
 * One node and what it holds, drawn once as plain elements: a list draws dozens of messages at a
 * time, and a component with a computation for every node (and every possible type of it) was
 * most of their cost. Values are taken into constants before the markup, where the compiler would
 * otherwise follow each call.
 */
const renderNode = (node: JsonNode, variant: RichTextVariant): JSX.Element => {
  const text = (name: string, fallback = "") => stringAttr(node, name) || fallback
  const optional = (name: string) => text(name) || undefined
  const nested = () => renderNodes(childrenOf(node), variant)
  const code = () =>
    childrenOf(node)
      .map((child) => child.text ?? "")
      .join("")
  const linkAttrs = () => ({
    targetType: text("targetType", "doc"),
    targetId: optional("targetId") ?? null,
    anchor: optional("anchor") ?? null,
    alias: optional("alias") ?? null,
    title: text("title"),
  })
  const wrap = (tag: string) => {
    const element = document.createElement(tag)
    insert(element, nested())
    return element
  }
  switch (node.type) {
    case "text":
      return renderText(node)
    case "paragraph":
      return wrap("p")
    case "heading": {
      const element = wrap(`h${Math.min(Math.max(Number(attr(node, "level")) || 1, 1), 6)}`)
      const id = optional("id")
      if (id !== undefined) element.id = id
      return element
    }
    case "blockquote":
      return wrap("blockquote")
    case "bulletList":
      return wrap("ul")
    case "orderedList": {
      const element = wrap("ol")
      const start = cellSpan(node, "start")
      if (start !== undefined) element.setAttribute("start", String(start))
      return element
    }
    case "listItem":
      return wrap("li")
    case "taskList": {
      const element = wrap("ul")
      element.dataset["type"] = "taskList"
      return element
    }
    case "taskItem":
      return renderTaskItem(node, variant)
    case "codeBlock": {
      const language = text("language")
      const source = code()
      return language === "mermaid" && variant === "doc" && source.trim() !== "" ? (
        <MermaidDiagram source={source} />
      ) : (
        <ComponentBlockView
          language={language}
          source={source}
          fallback={<CodeView language={language} code={source} />}
        />
      )
    }
    case "horizontalRule":
      return document.createElement("hr")
    case "hardBreak":
      return document.createElement("br")
    case "image": {
      const src = text("src")
      const alt = text("alt")
      // Opened whole in a tab of its own: the text shows it framed and no taller than a screen.
      return STORED_FILE_SRC.test(src) ? (
        <a href={src} target="_blank" rel="noopener" class="rich-image">
          <img
            src={src}
            alt={alt}
            loading="lazy"
            onLoad={(event) => (event.currentTarget.dataset.loaded = "")}
          />
        </a>
      ) : null
    }
    case "table": {
      const rows = nested()
      return (
        <div class="rich-table">
          <table>
            <tbody>{rows}</tbody>
          </table>
        </div>
      )
    }
    case "tableRow":
      return wrap("tr")
    case "tableHeader":
    case "tableCell": {
      const element = wrap(node.type === "tableHeader" ? "th" : "td")
      const colSpan = cellSpan(node, "colspan")
      const rowSpan = cellSpan(node, "rowspan")
      if (colSpan !== undefined) element.setAttribute("colspan", String(colSpan))
      if (rowSpan !== undefined) element.setAttribute("rowspan", String(rowSpan))
      return element
    }
    case "callout": {
      const element = wrap("aside")
      const foldable = attr(node, "foldable") === true
      const title = optional("title")
      element.dataset["callout"] = ""
      element.dataset["type"] = text("type", "note")
      if (title !== undefined) element.dataset["title"] = title
      if (foldable) element.dataset["foldable"] = ""
      if (foldable && attr(node, "folded") === true) element.dataset["folded"] = ""
      return element
    }
    case "mention": {
      const id = text("id")
      const type = text("type")
      const label = text("label", id)
      return <MentionChip id={id} type={type} label={label} />
    }
    case "wikilink": {
      const attrs = linkAttrs()
      return <WikilinkChip attrs={attrs} />
    }
    case "tag": {
      const path = text("path")
      return <TagChip path={path} />
    }
    case "taskEmbed": {
      const taskId = text("taskId")
      return variant === "doc" ? (
        <TaskEmbedCard taskId={taskId} />
      ) : (
        <p>
          <MentionChip id={taskId} type="task" label={taskId} />
        </p>
      )
    }
    case "fileAttachment": {
      const fileId = text("fileId")
      const name = text("name", "file")
      const size = Number(attr(node, "size") ?? 0) || 0
      return <FileAttachmentCard fileId={fileId} name={name} size={size} />
    }
    case "embed": {
      const attrs = linkAttrs()
      const asLink = { ...attrs, alias: null }
      return variant === "doc" ? (
        <EmbedBlock {...attrs} renderDoc={(doc) => <RichTextView doc={doc} />} />
      ) : (
        <p>
          <WikilinkChip attrs={asLink} />
        </p>
      )
    }
    case "mathInline":
    case "mathBlock": {
      const latex = text("latex")
      const display = node.type === "mathBlock"
      return <MathTex latex={latex} display={display} />
    }
    case "footnoteRef": {
      const element = document.createElement("sup")
      const id = optional("id")
      element.dataset["footnoteRef"] = ""
      if (id !== undefined) element.dataset["id"] = id
      element.textContent = text("id")
      return element
    }
    case "footnotes": {
      const element = wrap("section")
      element.dataset["footnotes"] = ""
      return element
    }
    case "footnote": {
      const element = wrap("div")
      const id = optional("id")
      element.dataset["footnote"] = ""
      if (id !== undefined) element.dataset["id"] = id
      return element
    }
    default:
      return childrenOf(node).length > 0 ? wrap("div") : null
  }
}

/**
 * Inside a group (`RichTextGroup`), its texts share one link menu and one preview renderer instead
 * of each building its own.
 */
const InGroup = createContext(false)

/** A doc's text inside a link's preview: on its own, out of any group (it shows in a portal). */
const renderPreview = (doc: unknown) => (
  <InGroup.Provider value={false}>
    <RichTextView doc={doc} variant="compact" />
  </InGroup.Provider>
)

/**
 * Many texts in a list (a conversation): one link menu and one preview renderer for all of them.
 * Each text's own were most of what a message cost to draw.
 */
export const RichTextGroup = (props: { readonly children: JSX.Element }) => (
  <ChipMenu>
    <DocRendererContext.Provider value={renderPreview}>
      <InGroup.Provider value={true}>{props.children}</InGroup.Provider>
    </DocRendererContext.Provider>
  </ChipMenu>
)

/** How long a text with link cards is on screen before they are asked for (ms). */
const CARDS_AFTER = 400

/**
 * Rich text read-only, in the shared `rich-text` styles. With `linkCards`, outside addresses a
 * link provider recognises get a card under the text, once the text has been on screen for a
 * moment: a list scrolled through quickly asks for none.
 */
export const RichTextView = (props: {
  readonly doc: unknown
  readonly variant?: RichTextVariant
  readonly linkCards?: boolean
  readonly class?: string
}) => {
  const grouped = useContext(InGroup)
  const root = createMemo(() => (isJsonNode(props.doc) ? props.doc : null))
  const [settled, setSettled] = createSignal(false)
  if (untrack(() => props.linkCards) === true) {
    const timer = window.setTimeout(() => setSettled(true), CARDS_AFTER)
    onCleanup(() => window.clearTimeout(timer))
  }
  const addresses = createMemo(
    () => (settled() && props.linkCards === true ? externalAddresses(props.doc) : []),
    [],
    {
      equals: (a, b) => a.length === b.length && a.every((address, index) => address === b[index]),
    },
  )
  const view = (
    <Show when={root()}>
      {(doc) => (
        <div>
          <div
            class={cx(
              // The size only: the line height is the editor's (`rich-text.css`), so a saved text
              // the editor takes over does not move, nor paint again as a larger element.
              "rich-text text-(length:--text-base)",
              props.variant === "compact" && "rich-text-compact",
              props.class,
            )}
          >
            {renderNodes(childrenOf(doc()), props.variant ?? "doc")}
          </div>
          <Show when={addresses().length > 0}>
            <LinkCards
              addresses={addresses()}
              variant={props.variant === "compact" ? "inline" : "card"}
            />
          </Show>
        </div>
      )}
    </Show>
  )
  // A context, read once: whether the text is in a group never changes for it.
  // oxlint-disable-next-line solid/components-return-once
  return grouped ? view : <RichTextGroup>{view}</RichTextGroup>
}
