import type { RichDoc } from "@audit/domain/tasks/schema"
import { cx, link } from "@audit/kit/recipes.ts"
import { linkTarget } from "@audit/web-core/links"
import { For, Match, Show, Switch, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"

interface Node {
  readonly type?: string
  readonly text?: string
  readonly attrs?: Readonly<Record<string, unknown>>
  readonly marks?: ReadonlyArray<{
    readonly type: string
    readonly attrs?: Record<string, unknown>
  }>
  readonly content?: ReadonlyArray<Node>
}

const attr = (node: Node, name: string) => {
  const value = node.attrs?.[name]
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined
}

/** Text with its marks: bold, italic, strike, code, and links that pass the app's link rules. */
const Text = (props: { node: Node }) => {
  const marks = () => props.node.marks ?? []
  const has = (type: string) => marks().some((mark) => mark.type === type)
  const href = () => {
    const mark = marks().find((candidate) => candidate.type === "link")
    const value = mark?.attrs?.["href"]
    if (typeof value !== "string") return undefined
    const target = linkTarget(value)
    return target === null
      ? undefined
      : target.kind === "app"
        ? { href: target.path, external: false }
        : target.kind === "external"
          ? { href: target.href, external: target.newTab }
          : { href: target.href, external: false }
  }
  const styled = () => (
    <span
      class={cx(
        has("bold") && "font-semibold",
        has("italic") && "italic",
        has("strike") && "line-through",
        has("code") && "rounded-sm bg-tint px-1 font-mono text-sm",
      )}
    >
      {props.node.text}
    </span>
  )
  return (
    <Show when={href()} fallback={styled()}>
      {(target) => (
        <a
          href={target().href}
          class={link}
          target={target().external ? "_blank" : undefined}
          rel={target().external ? "noreferrer noopener" : undefined}
        >
          {styled()}
        </a>
      )}
    </Show>
  )
}

const Children = (props: { node: Node }) => (
  <For each={props.node.content ?? []}>{(child) => <Block node={child} />}</For>
)

const headings: Record<string, string> = {
  "1": "text-xl font-semibold",
  "2": "text-lg font-semibold",
  "3": "text-base font-semibold",
}

const Block = (props: { node: Node }): JSX.Element => (
  <Switch fallback={<Children node={props.node} />}>
    <Match when={props.node.type === "text"}>
      <Text node={props.node} />
    </Match>
    <Match when={props.node.type === "paragraph"}>
      <p>
        <Children node={props.node} />
      </p>
    </Match>
    <Match when={props.node.type === "heading"}>
      <Dynamic
        component={`h${Math.min(6, Number(attr(props.node, "level") ?? 2) + 2)}`}
        class={headings[attr(props.node, "level") ?? "2"] ?? "font-semibold"}
      >
        <Children node={props.node} />
      </Dynamic>
    </Match>
    <Match when={props.node.type === "bulletList"}>
      <ul class="list-disc ps-5">
        <Children node={props.node} />
      </ul>
    </Match>
    <Match when={props.node.type === "orderedList"}>
      <ol class="list-decimal ps-5">
        <Children node={props.node} />
      </ol>
    </Match>
    <Match when={props.node.type === "taskList"}>
      <ul class="flex flex-col gap-1">
        <Children node={props.node} />
      </ul>
    </Match>
    <Match when={props.node.type === "taskItem"}>
      <li class="flex items-start gap-2">
        <input
          type="checkbox"
          checked={props.node.attrs?.["checked"] === true}
          disabled
          class="mt-1 accent-current"
        />
        <div class="min-w-0 flex-1">
          <Children node={props.node} />
        </div>
      </li>
    </Match>
    <Match when={props.node.type === "listItem"}>
      <li>
        <Children node={props.node} />
      </li>
    </Match>
    <Match when={props.node.type === "blockquote"}>
      <blockquote class="border-s-2 border-line ps-3 text-fg-subtle">
        <Children node={props.node} />
      </blockquote>
    </Match>
    <Match when={props.node.type === "codeBlock"}>
      <pre class="overflow-x-auto rounded-lg bg-elevated p-3 font-mono text-sm ring-1 ring-hairline">
        <code>
          <Children node={props.node} />
        </code>
      </pre>
    </Match>
    <Match when={props.node.type === "horizontalRule"}>
      <hr class="border-hairline" />
    </Match>
    <Match when={props.node.type === "hardBreak"}>
      <br />
    </Match>
    <Match when={props.node.type === "mention"}>
      <span class="font-medium text-fg-strong">@{attr(props.node, "label")}</span>
    </Match>
    <Match when={props.node.type === "wikilink"}>
      <span class="font-medium text-fg-strong">
        {attr(props.node, "alias") ?? attr(props.node, "title")}
      </span>
    </Match>
  </Switch>
)

/**
 * A rich text read-only: what the task's description and its comments say, until the editor
 * arrives. Unknown blocks show their text.
 */
export const RichTextView = (props: { doc: RichDoc; class?: string }) => (
  <div class={cx("flex flex-col gap-2 text-base text-fg", props.class)}>
    <Children node={props.doc as Node} />
  </div>
)
