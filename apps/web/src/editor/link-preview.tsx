/**
 * What a link to a doc or a task shows before it is followed, and the menu of every link chip.
 * The preview is read with the reader's access, so a target they may not read shows "Restricted
 * item", never its title. The doc's text is drawn by the renderer the surrounding text provides
 * (`DocRendererContext`): this module cannot import it without a cycle.
 */
import type { DocId, TaskId } from "@audit/domain/ids"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { HoverCard } from "@audit/kit/hover-card"
import type { TriggerRender } from "@audit/kit/polymorphic.ts"
import { docPreviewQuery } from "@audit/web-core/docs/queries"
import { formatLongDay } from "@audit/web-core/time"
import { taskDetailQuery } from "@audit/web-core/queries"
import { categoryNames } from "@audit/web-core/tasks/labels"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import Lock from "lucide-solid/icons/lock"
import { createContext, Match, Show, Switch, useContext, type JSX } from "solid-js"
import { TaskRef } from "../tasks/task-ref.tsx"
import { LinkMenu } from "./link-menu.tsx"

/** Draws a doc's text read-only inside a preview; the renderer around the link provides it. */
export const DocRendererContext = createContext<(doc: RichDoc) => JSX.Element>(() => null)

/** What a link leads to, when it has a preview: a doc (at a heading or block) or a task. */
export type PreviewTarget =
  | { readonly type: "doc"; readonly id: string; readonly anchor: string | null }
  | { readonly type: "task"; readonly id: string }

const Restricted = () => (
  <p class="flex items-center gap-1.5 text-sm text-fg-subtle">
    <Lock size={14} aria-hidden="true" />
    {t`Restricted item`}
  </p>
)

const Loading = () => <p class="text-sm text-fg-subtle">{t`Loading…`}</p>

const DocPreview = (props: { readonly id: string; readonly anchor: string | null }) => {
  const render = useContext(DocRendererContext)
  const preview = useQuery(() => docPreviewQuery(props.id as DocId, props.anchor))
  return (
    <Switch fallback={<Restricted />}>
      <Match when={preview.isPending}>
        <Loading />
      </Match>
      <Match when={preview.data}>
        {(doc) => (
          <div class="flex max-h-72 flex-col gap-1 overflow-hidden">
            <p class="truncate font-medium text-fg-strong" dir="auto">
              {doc().title}
            </p>
            <Show
              when={doc().content}
              fallback={<p class="text-sm text-fg-subtle">{t`This section no longer exists.`}</p>}
            >
              {(content) => <div class="text-sm">{render(content())}</div>}
            </Show>
          </div>
        )}
      </Match>
    </Switch>
  )
}

const TaskPreview = (props: { readonly id: string; readonly within: string | null }) => {
  const task = useQuery(() => ({ ...taskDetailQuery(props.id as TaskId), retry: false }))
  return (
    <Switch fallback={<Restricted />}>
      <Match when={task.isPending}>
        <Loading />
      </Match>
      <Match when={task.data}>
        {(data) => (
          <div class="flex min-w-0 flex-col gap-1">
            <TaskRef
              slug={data().projectSlug}
              number={data().number}
              within={props.within}
              class="text-sm text-fg-subtle"
            />
            <p class="line-clamp-3 font-medium text-fg-strong" dir="auto">
              {data().title}
            </p>
            <p class="text-sm text-fg-subtle">
              {categoryNames()[data().columnCategory]}
              {" · "}
              {data().dueAt === null
                ? t`No due date`
                : t`Due ${formatLongDay(data().dueAt as Date)}`}
            </p>
          </div>
        )}
      </Match>
    </Switch>
  )
}

/** A link with its preview, or the link alone when its target has none. */
export const Previewed = (props: {
  readonly target: PreviewTarget | null
  /** The project around the text, so its tasks read `#34`. */
  readonly within: string | null
  readonly link: TriggerRender
}) => (
  <Show when={props.target} keyed fallback={props.link({})}>
    {(target) => (
      <HoverCard trigger={props.link}>
        {target.type === "doc" ? (
          <DocPreview id={target.id} anchor={target.anchor} />
        ) : (
          <TaskPreview id={target.id} within={props.within} />
        )}
      </HoverCard>
    )}
  </Show>
)

/** The menu of the link chips in `children` (`LinkMenu`); one serves every chip of the text. */
export const ChipMenu = (props: { readonly children: JSX.Element }) => (
  <LinkMenu links="a[data-link-chip][href]">{props.children}</LinkMenu>
)
