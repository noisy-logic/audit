/**
 * Marks other features put on tasks' cards (an installed component's state of a linked item): the
 * board, My tasks and the task list draw them; a feature only answers them.
 *
 * Only cards that are drawn ask, and a list draws only what is near the view: a card that mounts
 * says so (`watchTaskMarks`), and the tasks that came into view within a short moment are asked
 * of each feature in one call, up to `BATCH` at a time. A call's answer is followed while any of
 * its cards stays drawn, and a little longer, so scrolling back and forth asks nothing again.
 * When an answer changes, only the cards whose marks changed hear of it.
 */
import type { Readable, TaskMark } from "@audit/component-sdk/web"
import { TASK_MARK_ICONS } from "@audit/component-sdk/web"

export interface FeatureTaskMarks {
  /** Unique across features: `<component>:<id>`. */
  readonly id: string
  /** The marks of these tasks, followed while subscribed; `undefined` when the feature failed. */
  readonly marks: (
    taskIds: ReadonlyArray<string>,
  ) => Readable<ReadonlyMap<string, TaskMark>> | undefined
}

/** A mark as the app draws it, with the feature it comes from. */
export interface ShownMark extends TaskMark {
  readonly source: string
}

/** Tasks asked of a feature in one call: a column's screenful and more. */
const BATCH = 100
/** How long cards that came into view are gathered before asking. */
const GATHER_MS = 60
/** How long an answer is followed after its last card went out of view. */
const LINGER_MS = 20_000
const LABEL_LENGTH = 120

const ICONS = new Set<string>(TASK_MARK_ICONS)
const TONES: Readonly<Record<string, true>> = {
  neutral: true,
  info: true,
  success: true,
  warning: true,
  danger: true,
}

interface Batch {
  readonly source: string
  readonly ids: ReadonlyArray<string>
  /** Its tasks whose cards are drawn. */
  live: number
  current: ReadonlyMap<string, TaskMark>
  stop: () => void
  linger: ReturnType<typeof setTimeout> | undefined
}

const sources = new Map<string, FeatureTaskMarks["marks"]>()
/** The drawn cards of each task, by what they run when its marks change. */
const watchers = new Map<string, Set<() => void>>()
/** By source, then task: the call that answers it. */
const asked = new Map<string, Map<string, Batch>>()
const pending = new Set<string>()
let gathering: ReturnType<typeof setTimeout> | undefined

const notify = (taskId: string) => {
  for (const listener of watchers.get(taskId) ?? []) listener()
}

/** What the app draws of a feature's mark: a known icon, a tone, a label of a sane length. */
const clean = (mark: TaskMark | undefined): TaskMark | undefined => {
  if (mark === undefined || typeof mark.label !== "string" || !ICONS.has(mark.icon)) return
  const label = mark.label.trim().slice(0, LABEL_LENGTH)
  if (label === "") return
  const tone = mark.tone !== undefined && TONES[mark.tone] === true ? mark.tone : "neutral"
  return { icon: mark.icon, label, tone }
}

const same = (a: TaskMark | undefined, b: TaskMark | undefined) =>
  a === b || (a?.icon === b?.icon && a?.label === b?.label && a?.tone === b?.tone)

/**
 * Drops `batch` once it has gone unwatched for a while. Started here, apart from the watcher: a
 * timer made inside it would keep the card that left, and its whole page, for that while.
 */
const lingerOn = (batch: Batch) => {
  batch.linger = setTimeout(() => drop(batch), LINGER_MS)
}

const drop = (batch: Batch) => {
  clearTimeout(batch.linger)
  batch.stop()
  const byTask = asked.get(batch.source)
  for (const id of batch.ids) {
    if (byTask?.get(id) !== batch) continue
    byTask.delete(id)
    if (batch.current.has(id)) notify(id)
  }
}

const ask = (source: string, read: FeatureTaskMarks["marks"], ids: ReadonlyArray<string>) => {
  const readable = read(ids)
  if (readable === undefined) return
  const byTask = asked.get(source) ?? new Map<string, Batch>()
  asked.set(source, byTask)
  const batch: Batch = {
    source,
    ids,
    live: ids.filter((id) => watchers.has(id)).length,
    current: new Map(),
    stop: () => {},
    linger: undefined,
  }
  for (const id of ids) byTask.set(id, batch)
  const take = () => {
    const before = batch.current
    const answer = readable.get()
    const next = new Map<string, TaskMark>()
    for (const id of ids) {
      const mark = clean(answer.get(id))
      if (mark !== undefined) next.set(id, same(mark, before.get(id)) ? before.get(id)! : mark)
    }
    batch.current = next
    for (const id of ids) if (next.get(id) !== before.get(id)) notify(id)
  }
  batch.stop = readable.subscribe(take)
  take()
}

const gather = () => {
  gathering = undefined
  const ids = [...pending].filter((id) => watchers.has(id))
  pending.clear()
  for (const [source, read] of sources) {
    const byTask = asked.get(source)
    const missing = ids.filter((id) => byTask?.has(id) !== true)
    for (let start = 0; start < missing.length; start += BATCH)
      ask(source, read, missing.slice(start, start + BATCH))
  }
}

const want = (ids: Iterable<string>) => {
  for (const id of ids) pending.add(id)
  if (sources.size > 0 && pending.size > 0) gathering ??= setTimeout(gather, GATHER_MS)
}

/** The marks on a task's card now, in the order the features were registered. */
export const taskMarksOf = (taskId: string): ReadonlyArray<ShownMark> => {
  const marks: Array<ShownMark> = []
  for (const source of sources.keys()) {
    const mark = asked.get(source)?.get(taskId)?.current.get(taskId)
    if (mark !== undefined) marks.push({ ...mark, source })
  }
  return marks
}

/**
 * A card of `taskId` is drawn: its marks are asked for (with the others that came into view), and
 * `changed` runs whenever they change, until the returned function says the card went.
 */
export const watchTaskMarks = (taskId: string, changed: () => void): (() => void) => {
  let listeners = watchers.get(taskId)
  if (listeners === undefined) {
    listeners = new Set()
    watchers.set(taskId, listeners)
    for (const byTask of asked.values()) {
      const batch = byTask.get(taskId)
      if (batch === undefined) continue
      batch.live++
      clearTimeout(batch.linger)
      batch.linger = undefined
    }
    want([taskId])
  }
  listeners.add(changed)
  return () => {
    const current = watchers.get(taskId)
    if (current === undefined || !current.delete(changed) || current.size > 0) return
    watchers.delete(taskId)
    for (const byTask of asked.values()) {
      const batch = byTask.get(taskId)
      if (batch === undefined || --batch.live > 0) continue
      lingerOn(batch)
    }
  }
}

/** Adds features' marks; the cards drawn now ask them at once. The returned function removes them. */
export const registerTaskMarks = (features: ReadonlyArray<FeatureTaskMarks>): (() => void) => {
  if (features.length === 0) return () => {}
  for (const feature of features) sources.set(feature.id, feature.marks)
  want(watchers.keys())
  return () => {
    for (const feature of features) {
      if (sources.get(feature.id) !== feature.marks) continue
      sources.delete(feature.id)
      const byTask = asked.get(feature.id)
      asked.delete(feature.id)
      for (const batch of new Set(byTask?.values())) {
        clearTimeout(batch.linger)
        batch.stop()
        for (const id of batch.current.keys()) notify(id)
      }
    }
  }
}
