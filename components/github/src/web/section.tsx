/**
 * The GitHub section of a task: the issues and pull requests it tracks, each in its compact form
 * with its state (one the reader may not see says only that it is there), why tracking is paused
 * when it is, adding one by address or by words, and the items on GitHub that mention the task.
 * The tracker of a private item may share its title and assignees with the task, told first who
 * will see them. The cards come from the host, as the reader may see them; the list follows the
 * server's `github.tracking` pushes and the host's `links.changed`.
 */
import { LINKS_CHANGED, type SectionProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { Banner } from "@audit/kit/banner"
import { Button, IconButton } from "@audit/kit/button"
import { Switch } from "@audit/kit/choice"
import { Input } from "@audit/kit/field"
import Plus from "lucide-solid/icons/plus"
import Search from "lucide-solid/icons/search"
import X from "lucide-solid/icons/x"
import { createMemo, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js"
import {
  createQuery,
  GitHubScope,
  keys,
  messageOf,
  type TaskItem,
  type TrackedItem,
  type TrackingView,
  useGitHub,
} from "./app.tsx"
import { CardView } from "./card-view.tsx"
import type { TextKey } from "./i18n.ts"

const HIDDEN = { state: "hidden" } as const

/** `owner/repo#12` from an item's address, for buttons' names. */
const nameOf = (url: string) => {
  const match = /\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)/.exec(url)
  return match === null ? url : `${match[1]}#${match[2]}`
}

/**
 * The switch that lets a private item's title and assignees reach the task, off until its tracker
 * turns it on, with who would then see them.
 */
const Share = (props: {
  readonly taskId: string
  readonly item: Extract<TaskItem, { visible: true }>
  readonly onChanged: () => void
}) => {
  const { context, t } = useGitHub()
  const audience = createQuery(context, () => ({
    queryKey: keys.audience(props.taskId),
    queryFn: () =>
      context.api.json<{ people: ReadonlyArray<unknown>; more: boolean }>(
        "GET",
        `/tasks/${props.taskId}/tracking/audience`,
      ),
    staleTime: 60_000,
  }))
  const [busy, setBusy] = createSignal(false)
  const change = async (share: boolean) => {
    setBusy(true)
    try {
      await context.api.json("PUT", `/tasks/${props.taskId}/tracking/${props.item.id}/share`, {
        share,
      })
      props.onChanged()
      context.toast({ title: share ? t("sharedToast") : t("unsharedToast") })
    } catch (failure) {
      context.toast({ title: messageOf(failure, t), tone: "error" })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div class="gh-share">
      <Switch
        label={t("shareLabel")}
        checked={props.item.shared}
        disabled={busy()}
        onChange={(share) => void change(share)}
      />
      <p class="gh-help">
        <Show when={audience().data} fallback={t("shareHelp", { count: "…" })}>
          {(seen) =>
            t(seen().more ? "shareHelpMore" : "shareHelp", { count: seen().people.length })
          }
        </Show>
      </p>
    </div>
  )
}

const Tracking = (props: { readonly taskId: string }) => {
  const { context, t } = useGitHub()
  const tracking = createQuery(context, () => ({
    queryKey: keys.tracking(props.taskId),
    queryFn: () => context.api.json<TrackingView>("GET", `/tasks/${props.taskId}/tracking`),
  }))
  const urls = createMemo(
    () => [
      ...(tracking().data?.items ?? []).flatMap((item) => (item.visible ? [item.url] : [])),
      ...(tracking().data?.suggestions ?? []).map((item) => item.url),
    ],
    [],
    { equals: (a, b) => a.length === b.length && a.every((url, index) => url === b[index]) },
  )
  const previews = createQuery(context, () => ({
    queryKey: keys.previews(urls()),
    queryFn: () => context.links.preview(urls()),
    enabled: urls().length > 0,
    staleTime: 60_000,
  }))
  const viewOf = (url: string) =>
    previews().data?.find((preview) => preview.url === url)?.view ?? HIDDEN
  const refresh = () =>
    void context.queryClient.invalidateQueries({ queryKey: keys.tracking(props.taskId) })
  onCleanup(
    context.onRealtime("github.tracking", (data) => {
      if (
        typeof data === "object" &&
        data !== null &&
        "taskId" in data &&
        data.taskId === props.taskId
      )
        refresh()
    }),
  )
  onCleanup(
    context.onRealtime(LINKS_CHANGED, () =>
      context.queryClient.invalidateQueries({ queryKey: ["github", "previews"] }),
    ),
  )

  const [text, setText] = createSignal("")
  const [error, setError] = createSignal<string | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [results, setResults] = createSignal<ReadonlyArray<{
    readonly url: string
    readonly title: string
  }> | null>(null)
  const inputId = createUniqueId()
  const errorId = createUniqueId()

  const track = async (url: string) => {
    setBusy(true)
    setError(null)
    try {
      const view = await context.api.json<TrackingView>("POST", `/tasks/${props.taskId}/tracking`, {
        url,
      })
      context.queryClient.setQueryData(keys.tracking(props.taskId), view)
      setText("")
      setResults(null)
      context.toast({ title: t("trackedToast", { name: nameOf(url) }), tone: "success" })
    } catch (failure) {
      setError(messageOf(failure, t))
    } finally {
      setBusy(false)
    }
  }

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const value = text().trim()
    if (value === "") return
    if (/^https?:\/\//i.test(value)) return track(value)
    setBusy(true)
    setError(null)
    try {
      const found = await context.links.search("item", value, 10)
      setResults(found.map((result) => ({ url: result.url, title: result.card.title })))
    } catch {
      setError(t("searchFailed"))
    } finally {
      setBusy(false)
    }
  }

  const untrack = async (item: TaskItem) => {
    try {
      await context.api.json("DELETE", `/tasks/${props.taskId}/tracking/${item.id}`)
      refresh()
      context.toast({ title: t("stopped") })
    } catch (failure) {
      context.toast({ title: messageOf(failure, t), tone: "error" })
    }
  }

  const dismiss = async (item: TrackedItem) => {
    await context.api
      .json(
        "POST",
        `/tasks/${props.taskId}/suggestions/${encodeURIComponent(item.host)}/${item.repository}/${item.number}/dismiss`,
      )
      .then(refresh, (failure: unknown) =>
        context.toast({ title: messageOf(failure, t), tone: "error" }),
      )
  }

  return (
    <div class="gh-section">
      <Show when={tracking().data?.paused}>
        {(reason) => (
          <Banner tone="warning" title={t("pausedTitle")}>
            {t(`paused_${reason()}` as TextKey)}
          </Banner>
        )}
      </Show>
      <Show
        when={(tracking().data?.items.length ?? 0) > 0}
        fallback={
          <Show when={tracking().data !== undefined}>
            <p class="gh-help">{t("nothingTracked")}</p>
          </Show>
        }
      >
        <ul class="gh-list" aria-label={t("tracked")}>
          <For each={tracking().data?.items}>
            {(item) => (
              <li class="gh-tracked">
                <div class="gh-row">
                  <Show
                    when={item.visible ? item : undefined}
                    fallback={<p class="gh-row-card gh-help">{t("hiddenItem")}</p>}
                  >
                    {(seen) => (
                      <div class="gh-row-card">
                        <CardView url={seen().url} view={viewOf(seen().url)} variant="inline" />
                      </div>
                    )}
                  </Show>
                  <IconButton
                    size="sm"
                    icon={X}
                    label={
                      item.visible
                        ? t("stopTracking", { name: nameOf(item.url) })
                        : t("stopTrackingHidden")
                    }
                    onClick={() => void untrack(item)}
                  />
                </div>
                <Show
                  when={
                    item.visible && item.private && item.trackedBy === context.user?.id
                      ? item
                      : undefined
                  }
                >
                  {(mine) => <Share taskId={props.taskId} item={mine()} onChanged={refresh} />}
                </Show>
              </li>
            )}
          </For>
        </ul>
        <p class="gh-help">{t("readOnly")}</p>
      </Show>
      <form class="gh-add" onSubmit={(event) => void submit(event)}>
        <label class="gh-sr" for={inputId}>
          {t("addressOrWords")}
        </label>
        <Input
          id={inputId}
          size="sm"
          class="gh-add-input"
          value={text()}
          placeholder={t("trackHint")}
          aria-describedby={error() === null ? undefined : errorId}
          invalid={error() !== null}
          onInput={(event) => {
            setText(event.currentTarget.value)
            setError(null)
          }}
        />
        <Button
          type="submit"
          size="sm"
          icon={/^https?:\/\//i.test(text().trim()) ? Plus : Search}
          loading={busy()}
        >
          {/^https?:\/\//i.test(text().trim()) ? t("track") : t("search")}
        </Button>
      </form>
      <Show when={error()}>
        {(message) => (
          <p class="gh-error" id={errorId} role="alert">
            {message()}
          </p>
        )}
      </Show>
      <Show when={results()}>
        {(found) => (
          <Show when={found().length > 0} fallback={<p class="gh-help">{t("noResults")}</p>}>
            <ul class="gh-list">
              <For each={found()}>
                {(result) => (
                  <li class="gh-row">
                    <a
                      class="gh-row-card gh-title"
                      href={result.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      dir="auto"
                    >
                      {result.title}
                      <span class="gh-ref"> {nameOf(result.url)}</span>
                    </a>
                    <Button size="sm" onClick={() => void track(result.url)}>
                      {t("track")}
                    </Button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>
      <Show when={(tracking().data?.suggestions.length ?? 0) > 0}>
        <h4 class="gh-subhead">{t("suggestions")}</h4>
        <ul class="gh-list">
          <For each={tracking().data?.suggestions}>
            {(item) => (
              <li class="gh-row">
                <div class="gh-row-card">
                  <CardView url={item.url} view={viewOf(item.url)} variant="inline" />
                </div>
                <Button size="sm" onClick={() => void track(item.url)}>
                  {t("track")}
                </Button>
                <IconButton
                  size="sm"
                  icon={X}
                  label={t("dismiss", { name: nameOf(item.url) })}
                  onClick={() => void dismiss(item)}
                />
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  )
}

const Section = (props: SectionProps) => (
  <GitHubScope>
    <Tracking taskId={props.id} />
  </GitHubScope>
)

export default solid(Section)
