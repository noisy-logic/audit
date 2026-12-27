import type { TaskMarkIcon } from "@audit/component-sdk/web"
import { iconCopies } from "@audit/kit/icon-copy.ts"
import { cx } from "@audit/kit/recipes.ts"
import { type ShownMark, taskMarksOf, watchTaskMarks } from "@audit/web-core/tasks/marks"
import CircleCheck from "lucide-solid/icons/circle-check"
import CircleDot from "lucide-solid/icons/circle-dot"
import CircleX from "lucide-solid/icons/circle-x"
import Clock from "lucide-solid/icons/clock"
import GitMerge from "lucide-solid/icons/git-merge"
import GitPullRequest from "lucide-solid/icons/git-pull-request"
import GitPullRequestClosed from "lucide-solid/icons/git-pull-request-closed"
import GitPullRequestDraft from "lucide-solid/icons/git-pull-request-draft"
import Link from "lucide-solid/icons/link"
import Pause from "lucide-solid/icons/pause"
import TriangleAlert from "lucide-solid/icons/triangle-exclamation-point"
import { createRenderEffect, createSignal, For, onCleanup, Show } from "solid-js"

// Copied for each mark, not drawn anew.
const ICONS: Readonly<Record<TaskMarkIcon, () => Node>> = {
  "circle-dot": iconCopies(CircleDot, 14),
  "circle-check": iconCopies(CircleCheck, 14),
  "circle-x": iconCopies(CircleX, 14),
  "git-pull-request": iconCopies(GitPullRequest, 14),
  "git-pull-request-draft": iconCopies(GitPullRequestDraft, 14),
  "git-pull-request-closed": iconCopies(GitPullRequestClosed, 14),
  "git-merge": iconCopies(GitMerge, 14),
  pause: iconCopies(Pause, 14),
  "triangle-alert": iconCopies(TriangleAlert, 14),
  clock: iconCopies(Clock, 14),
  link: iconCopies(Link, 14),
}

// Quiet as the card's other facts; a tone tints the icon, which already tells the state.
const TONES: Readonly<Record<NonNullable<ShownMark["tone"]>, string>> = {
  neutral: "text-fg-subtle",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
}

const sameMarks = (a: ReadonlyArray<ShownMark>, b: ReadonlyArray<ShownMark>) =>
  a.length === b.length &&
  a.every(
    (mark, index) =>
      mark.source === b[index]?.source &&
      mark.icon === b[index].icon &&
      mark.label === b[index].label &&
      mark.tone === b[index].tone,
  )

/**
 * The marks installed components put on a task's card or row: an icon each, its label read out
 * and shown on hover. Asks for them while drawn (see `tasks/marks.ts`); nothing shows without one.
 */
export const TaskMarks = (props: { readonly taskId: string; readonly class?: string }) => {
  const [marks, setMarks] = createSignal<ReadonlyArray<ShownMark>>([], { equals: sameMarks })
  // A row of the task list shows another task as it scrolls: follow the one it shows now.
  createRenderEffect(() => {
    const taskId = props.taskId
    setMarks(taskMarksOf(taskId))
    onCleanup(watchTaskMarks(taskId, () => setMarks(taskMarksOf(taskId))))
  })
  return (
    <Show when={marks().length > 0}>
      <span class={cx("inline-flex items-center gap-1.5", props.class)}>
        <For each={marks()}>
          {(mark) => (
            <span
              class={cx("inline-flex", TONES[mark.tone ?? "neutral"])}
              title={mark.label}
              data-task-mark={mark.source}
            >
              {ICONS[mark.icon]()}
              <span class="sr-only">{mark.label}</span>
            </span>
          )}
        </For>
      </span>
    </Show>
  )
}
