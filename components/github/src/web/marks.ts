/**
 * The mark of a task that tracks GitHub items, on its card in the board, My tasks and the task
 * list: the state of what it tracks, as the reader may see it, or that its tracking is paused.
 * Loaded the first time a card asks, so `web.js` carries none of it.
 */
import { LINKS_CHANGED, type TaskMark, type WebContext } from "@audit/component-sdk/web"
import { loadTable, translator, type Translate } from "./i18n.ts"

/** What `POST /marks` answers for a task: only the items the reader may see. */
interface Tracked {
  readonly paused: string | null
  readonly items: ReadonlyArray<{
    readonly kind: "issue" | "pull"
    readonly state: "open" | "closed" | "merged" | null
  }>
}

/** After access changed somewhere, the marks in view are asked again once things settle. */
const SETTLE_MS = 1000

const finished = (state: Tracked["items"][number]["state"]) =>
  state === "closed" || state === "merged"

/** One item's mark: each state has its own icon, so the tint is never the only difference. */
const itemMark = (t: Translate, item: Tracked["items"][number]): TaskMark => {
  if (item.kind === "pull") {
    if (item.state === "merged")
      return { icon: "git-merge", label: t("markPullMerged"), tone: "success" }
    if (item.state === "closed")
      return { icon: "git-pull-request-closed", label: t("markPullClosed") }
    if (item.state === "open") return { icon: "git-pull-request", label: t("markPullOpen") }
  } else {
    if (item.state === "closed")
      return { icon: "circle-check", label: t("markIssueClosed"), tone: "success" }
    if (item.state === "open") return { icon: "circle-dot", label: t("markIssueOpen") }
  }
  return { icon: "link", label: t("markUnknown") }
}

export const markOf = (t: Translate, tracked: Tracked): TaskMark | undefined => {
  if (tracked.paused !== null) return { icon: "pause", label: t("markPaused"), tone: "warning" }
  const [first, ...others] = tracked.items
  if (first === undefined) return undefined
  if (others.length === 0) return itemMark(t, first)
  const count = tracked.items.length
  const open = tracked.items.filter((item) => !finished(item.state)).length
  if (open === 0)
    return { icon: "circle-check", label: t("markItemsDone", { count }), tone: "success" }
  return {
    icon: tracked.items.some((item) => item.kind === "pull") ? "git-pull-request" : "circle-dot",
    label: t("markItems", { count, open }),
  }
}

/**
 * Follows the marks of `taskIds` into `set` until the returned function is called: asked once, a
 * task's again when its tracking changes, all of them when who may see what changed.
 */
export const followMarks = (
  context: WebContext,
  taskIds: ReadonlyArray<string>,
  set: (marks: ReadonlyMap<string, TaskMark>) => void,
): (() => void) => {
  const wanted = new Set(taskIds)
  let t: Translate | undefined
  let latest: Readonly<Record<string, Tracked>> = {}
  let stopped = false
  let settling: ReturnType<typeof setTimeout> | undefined
  const show = () => {
    if (t === undefined || stopped) return
    const marks = new Map<string, TaskMark>()
    for (const [taskId, tracked] of Object.entries(latest)) {
      const mark = markOf(t, tracked)
      if (mark !== undefined) marks.set(taskId, mark)
    }
    set(marks)
  }
  const ask = (ids: ReadonlyArray<string>) =>
    void context.api.json<Record<string, Tracked>>("POST", "/marks", { taskIds: ids }).then(
      (answer) => {
        const kept = Object.entries(latest).filter(([taskId]) => !ids.includes(taskId))
        latest = { ...Object.fromEntries(kept), ...answer }
        show()
      },
      // A card without its mark says nothing wrong; the next change asks again.
      () => {},
    )
  void loadTable(context.locale).then((table) => {
    t = translator(table)
    show()
  })
  ask(taskIds)
  const stops = [
    context.onRealtime("github.tracking", (data) => {
      if (
        typeof data === "object" &&
        data !== null &&
        "taskId" in data &&
        typeof data.taskId === "string" &&
        wanted.has(data.taskId)
      )
        ask([data.taskId])
    }),
    context.onRealtime(LINKS_CHANGED, () => {
      clearTimeout(settling)
      settling = setTimeout(() => ask(taskIds), SETTLE_MS)
    }),
  ]
  return () => {
    stopped = true
    clearTimeout(settling)
    for (const stop of stops) stop()
  }
}
