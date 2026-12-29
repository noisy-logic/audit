/**
 * Stored rich text (ProseMirror JSON) shown read-only: every node the editor writes, in the
 * editor's own markup, so saved text looks as it did while written. Plain DOM, no editor: reading a
 * task, a comment or a message never downloads TipTap. `doc` is the whole dialect (descriptions,
 * docs, previews); `compact` is the chat subset with a tighter rhythm, where an embed reads as a
 * link and a diagram stays code.
 */
import { attr, childrenOf, isJsonNode, stringAttr, type JsonNode } from "@audit/editor/json"
import { cx } from "@audit/kit/recipes.ts"
import { externalAddresses } from "@audit/web-core/editor/link-cards"
import { followLink, linkTarget } from "@audit/web-core/links"
import { useNavigate } from "@tanstack/solid-router"
import { createMemo, createUniqueId, For, Match, Show, Switch, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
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

/** Text in its marks, the link outermost so the whole styled run is one link. */
const Text = (props: { readonly node: JsonNode }) => {
  const styled = (index: number): JSX.Element => {
    const marks = props.node.marks ?? []
    if (index >= marks.length) return props.node.text ?? ""
    const mark = marks[index]
    // An open comment's highlight, drawn as the editor's (`editor/comments-anchor`).
    if (mark?.type === "comment")
      return (
        <span class="rounded-sm bg-warning-tint" data-comment-id={String(mark.attrs?.["id"] ?? "")}>
          {styled(index + 1)}
        </span>
      )
    const tag = MARK_TAGS[mark?.type ?? ""]
    return tag === undefined ? (
      styled(index + 1)
    ) : (
      <Dynamic component={tag}>{styled(index + 1)}</Dynamic>
    )
  }
  const href = () => {
    const link = props.node.marks?.find((mark) => mark.type === "link")
    const value = link?.attrs?.["href"]
    return typeof value === "string" ? value : undefined
  }
  return (
    <Show when={href()} fallback={styled(0)}>
      {(link) => <RichLink href={link()}>{styled(0)}</RichLink>}
    </Show>
  )
}

/** A checklist item in the editor's markup; its read-only box is named by the item's text. */
const TaskItem = (props: { readonly node: JsonNode; readonly variant: RichTextVariant }) => {
  const id = createUniqueId()
  const checked = () => attr(props.node, "checked") === true
  return (
    <li data-type="taskItem" data-checked={checked() ? "true" : "false"}>
      <span data-task-check="">
        <input type="checkbox" checked={checked()} disabled aria-labelledby={id} />
      </span>
      <div id={id}>
        <Nodes nodes={childrenOf(props.node)} variant={props.variant} />
      </div>
    </li>
  )
}

const cellSpan = (node: JsonNode, name: string) => {
  const value = attr(node, name)
  return typeof value === "number" && Number.isInteger(value) && value > 1 ? value : undefined
}

const Nodes = (props: {
  readonly nodes: ReadonlyArray<JsonNode>
  readonly variant: RichTextVariant
}) => <For each={props.nodes}>{(node) => <Node node={node} variant={props.variant} />}</For>

const Node = (props: {
  readonly node: JsonNode
  readonly variant: RichTextVariant
}): JSX.Element => {
  const node = () => props.node
  const children = () => <Nodes nodes={childrenOf(props.node)} variant={props.variant} />
  const text = (name: string, fallback = "") => stringAttr(props.node, name) || fallback
  const optional = (name: string) => text(name) || undefined
  const code = () =>
    childrenOf(props.node)
      .map((child) => child.text ?? "")
      .join("")
  const linkAttrs = () => ({
    targetType: text("targetType", "doc"),
    targetId: optional("targetId") ?? null,
    anchor: optional("anchor") ?? null,
    alias: optional("alias") ?? null,
    title: text("title"),
  })
  return (
    <Switch
      fallback={
        <Show when={childrenOf(props.node).length > 0}>
          <div>{children()}</div>
        </Show>
      }
    >
      <Match when={node().type === "text"}>
        <Text node={props.node} />
      </Match>
      <Match when={node().type === "paragraph"}>
        <p>{children()}</p>
      </Match>
      <Match when={node().type === "heading"}>
        <Dynamic
          component={`h${Math.min(Math.max(Number(attr(props.node, "level")) || 1, 1), 6)}`}
          id={optional("id")}
        >
          {children()}
        </Dynamic>
      </Match>
      <Match when={node().type === "blockquote"}>
        <blockquote>{children()}</blockquote>
      </Match>
      <Match when={node().type === "bulletList"}>
        <ul>{children()}</ul>
      </Match>
      <Match when={node().type === "orderedList"}>
        <ol start={cellSpan(props.node, "start")}>{children()}</ol>
      </Match>
      <Match when={node().type === "listItem"}>
        <li>{children()}</li>
      </Match>
      <Match when={node().type === "taskList"}>
        <ul data-type="taskList">{children()}</ul>
      </Match>
      <Match when={node().type === "taskItem"}>
        <TaskItem node={props.node} variant={props.variant} />
      </Match>
      <Match when={node().type === "codeBlock"}>
        <Show
          when={text("language") === "mermaid" && props.variant === "doc" && code().trim() !== ""}
          fallback={
            <ComponentBlockView
              language={text("language")}
              source={code()}
              fallback={<CodeView language={text("language")} code={code()} />}
            />
          }
        >
          <MermaidDiagram source={code()} />
        </Show>
      </Match>
      <Match when={node().type === "horizontalRule"}>
        <hr />
      </Match>
      <Match when={node().type === "hardBreak"}>
        <br />
      </Match>
      <Match when={node().type === "image"}>
        <Show when={STORED_FILE_SRC.test(text("src"))}>
          <img src={text("src")} alt={text("alt")} loading="lazy" />
        </Show>
      </Match>
      <Match when={node().type === "table"}>
        <div class="rich-table">
          <table>
            <tbody>{children()}</tbody>
          </table>
        </div>
      </Match>
      <Match when={node().type === "tableRow"}>
        <tr>{children()}</tr>
      </Match>
      <Match when={node().type === "tableHeader" || node().type === "tableCell"}>
        <Dynamic
          component={node().type === "tableHeader" ? "th" : "td"}
          colSpan={cellSpan(props.node, "colspan")}
          rowSpan={cellSpan(props.node, "rowspan")}
        >
          {children()}
        </Dynamic>
      </Match>
      <Match when={node().type === "callout"}>
        <aside
          data-callout=""
          data-type={text("type", "note")}
          data-title={optional("title")}
          data-foldable={attr(props.node, "foldable") === true ? "" : undefined}
          data-folded={
            attr(props.node, "foldable") === true && attr(props.node, "folded") === true
              ? ""
              : undefined
          }
        >
          {children()}
        </aside>
      </Match>
      <Match when={node().type === "mention"}>
        <MentionChip id={text("id")} type={text("type")} label={text("label", text("id"))} />
      </Match>
      <Match when={node().type === "wikilink"}>
        <WikilinkChip attrs={linkAttrs()} />
      </Match>
      <Match when={node().type === "tag"}>
        <TagChip path={text("path")} />
      </Match>
      <Match when={node().type === "taskEmbed"}>
        <Show
          when={props.variant === "doc"}
          fallback={
            <p>
              <MentionChip id={text("taskId")} type="task" label={text("taskId")} />
            </p>
          }
        >
          <TaskEmbedCard taskId={text("taskId")} />
        </Show>
      </Match>
      <Match when={node().type === "fileAttachment"}>
        <FileAttachmentCard
          fileId={text("fileId")}
          name={text("name", "file")}
          size={Number(attr(props.node, "size") ?? 0) || 0}
        />
      </Match>
      <Match when={node().type === "embed"}>
        <Show
          when={props.variant === "doc"}
          fallback={
            <p>
              <WikilinkChip attrs={{ ...linkAttrs(), alias: null }} />
            </p>
          }
        >
          <EmbedBlock {...linkAttrs()} renderDoc={(doc) => <RichTextView doc={doc} />} />
        </Show>
      </Match>
      <Match when={node().type === "mathInline" || node().type === "mathBlock"}>
        <MathTex latex={text("latex")} display={node().type === "mathBlock"} />
      </Match>
      <Match when={node().type === "footnoteRef"}>
        <sup data-footnote-ref="" data-id={optional("id")}>
          {text("id")}
        </sup>
      </Match>
      <Match when={node().type === "footnotes"}>
        <section data-footnotes="">{children()}</section>
      </Match>
      <Match when={node().type === "footnote"}>
        <div data-footnote="" data-id={optional("id")}>
          {children()}
        </div>
      </Match>
    </Switch>
  )
}

/**
 * Rich text read-only, in the shared `rich-text` styles. With `linkCards`, outside addresses a
 * link provider recognises get a card under the text.
 */
/** A doc's text inside a link's preview. */
const renderPreview = (doc: unknown) => <RichTextView doc={doc} variant="compact" />

export const RichTextView = (props: {
  readonly doc: unknown
  readonly variant?: RichTextVariant
  readonly linkCards?: boolean
  readonly class?: string
}) => {
  const root = createMemo(() => (isJsonNode(props.doc) ? props.doc : null))
  const addresses = createMemo(
    () => (props.linkCards === true ? externalAddresses(props.doc) : []),
    [],
    {
      equals: (a, b) => a.length === b.length && a.every((address, index) => address === b[index]),
    },
  )
  return (
    <Show when={root()}>
      {(doc) => (
        <ChipMenu>
          <DocRendererContext.Provider value={renderPreview}>
            <div>
              <div
                class={cx(
                  "rich-text text-base",
                  props.variant === "compact" && "rich-text-compact",
                  props.class,
                )}
              >
                <Nodes nodes={childrenOf(doc())} variant={props.variant ?? "doc"} />
              </div>
              <Show when={addresses().length > 0}>
                <LinkCards
                  addresses={addresses()}
                  variant={props.variant === "compact" ? "inline" : "card"}
                />
              </Show>
            </div>
          </DocRendererContext.Provider>
        </ChipMenu>
      )}
    </Show>
  )
}
