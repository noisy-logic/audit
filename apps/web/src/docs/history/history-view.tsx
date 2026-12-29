/**
 * A doc's version history in the side pane: who saved each version and when, named versions, and
 * a version opened in a dialog with its changes since the one before it, the whole text, and
 * Restore for people who may edit the doc.
 */
import type { DocVersion } from "@audit/domain/docs/schema"
import type { DocId } from "@audit/domain/ids"
import { roleAtLeast } from "@audit/domain/roles"
import { Button } from "@audit/kit/button"
import { SegmentedControl } from "@audit/kit/choice"
import { ConfirmDialog, Dialog } from "@audit/kit/dialog"
import { Input } from "@audit/kit/field"
import { SkeletonText } from "@audit/kit/skeleton"
import { badge, cx } from "@audit/kit/recipes.ts"
import { callApi } from "@audit/web-core/api"
import type * as DiffModule from "@audit/web-core/docs/diff"
import { docQuery, invalidateDoc, versionQuery, versionsQuery } from "@audit/web-core/docs/queries"
import { liveDocSent } from "@audit/web-core/docs/live-docs"
import { formatDateTime } from "@audit/web-core/time"
import { membersQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { createSignal, For, Match, Show, Switch } from "solid-js"
import { RichTextView } from "../../editor/index.ts"

const kindLabel = (version: DocVersion): string =>
  version.kind === "restore"
    ? t`Restored`
    : version.kind === "named"
      ? t`Named`
      : t`Saved automatically`

export const HistoryView = (props: { readonly docId: DocId }) => {
  const queryClient = useQueryClient()
  const doc = useQuery(() => docQuery(props.docId))
  const versions = useQuery(() => versionsQuery(props.docId))
  const members = useQuery(() => membersQuery)
  const canWrite = () => doc.isSuccess && roleAtLeast(doc.data.myRole, "editor")
  const nameOf = (version: DocVersion) =>
    version.createdBy === null
      ? t`The system`
      : ((members.isPending ? undefined : members.data)?.find(
          (member) => member.userId === version.createdBy,
        )?.displayName ?? t`A former member`)
  const [label, setLabel] = createSignal("")
  const [open, setOpen] = createSignal<DocVersion | null>(null)
  // Focus goes back to the row the dialog was opened from.
  let opener: HTMLElement | null = null

  const create = useMutation(() => ({
    mutationFn: async (name: string) => {
      await liveDocSent(props.docId)
      return callApi((api) =>
        api.docs.createVersion({ params: { docId: props.docId }, payload: { label: name } }),
      )
    },
    onSuccess: () => {
      setLabel("")
      void queryClient.invalidateQueries({ queryKey: versionsQuery(props.docId).queryKey })
    },
  }))

  return (
    <div class="flex flex-col gap-3 py-3">
      <Show when={canWrite()}>
        <form
          class="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            const name = label().trim()
            if (name !== "") create.mutate(name)
          }}
        >
          <Input
            size="sm"
            aria-label={t`Version name`}
            placeholder={t`Name this version`}
            maxLength={120}
            value={label()}
            onInput={(event) => setLabel(event.currentTarget.value)}
          />
          <Button
            type="submit"
            size="sm"
            disabled={create.isPending || label().trim() === ""}
            class="self-start"
          >
            {t`Save version`}
          </Button>
          <Show when={create.isError}>
            <p role="alert" class="text-xs text-danger">
              {t`The version could not be saved. Try again.`}
            </p>
          </Show>
        </form>
      </Show>
      <Switch>
        <Match when={versions.isPending}>
          <SkeletonText lines={4} />
        </Match>
        <Match when={versions.isError}>
          <p role="alert" class="px-2 text-sm text-danger">
            {t`The history could not be loaded.`}{" "}
            <button type="button" class="underline" onClick={() => void versions.refetch()}>
              {t`Try again`}
            </button>
          </p>
        </Match>
        <Match when={(versions.data ?? []).length === 0}>
          <p class="px-2 py-6 text-center text-sm text-fg-subtle">
            {t`No versions yet. While the doc changes, one version a day is kept, one before each edit by the assistant, and those you save here.`}
          </p>
        </Match>
        <Match when={true}>
          <ol aria-label={t`Versions`} class="flex flex-col">
            <For each={versions.data}>
              {(version) => (
                <li>
                  <button
                    type="button"
                    class="flex w-full min-w-0 flex-col items-start gap-0.5 rounded-md px-2 py-2 text-start hover:bg-tint focus-visible:outline-2 focus-visible:outline-focus"
                    onClick={(event) => {
                      opener = event.currentTarget
                      setOpen(version)
                    }}
                  >
                    <span class="flex w-full min-w-0 items-center gap-2">
                      <span class="min-w-0 flex-1 truncate text-sm font-medium text-fg">
                        {version.label ?? formatDateTime(version.createdAt)}
                      </span>
                      <Show when={version.kind !== "auto"}>
                        <span class={badge()}>{kindLabel(version)}</span>
                      </Show>
                    </span>
                    <span class="w-full truncate text-xs text-fg-subtle">
                      {version.label === null
                        ? nameOf(version)
                        : `${nameOf(version)} · ${formatDateTime(version.createdAt)}`}
                    </span>
                  </button>
                </li>
              )}
            </For>
          </ol>
        </Match>
      </Switch>
      <Show when={open()} keyed>
        {(version) => (
          <VersionDialog
            docId={props.docId}
            version={version}
            previous={versions.data?.find((other) => other.version < version.version)}
            title={version.label ?? formatDateTime(version.createdAt)}
            byline={`${nameOf(version)} · ${formatDateTime(version.createdAt)}`}
            canRestore={canWrite()}
            onClose={() => {
              setOpen(null)
              opener?.focus()
            }}
            onRestored={() => void invalidateDoc(queryClient, props.docId)}
          />
        )}
      </Show>
    </div>
  )
}

const VersionDialog = (props: {
  readonly docId: DocId
  readonly version: DocVersion
  /** The version saved before it, to compare with; none for the first. */
  readonly previous: DocVersion | undefined
  readonly title: string
  readonly byline: string
  readonly canRestore: boolean
  readonly onClose: () => void
  readonly onRestored: () => void
}) => {
  const content = useQuery(() => versionQuery(props.docId, props.version.id))
  const before = useQuery(() => ({
    ...versionQuery(props.docId, props.previous?.id ?? props.version.id),
    enabled: props.previous !== undefined,
  }))
  // The diff reads the versions as Markdown; that writer loads with the first dialog, not the pane.
  const [differ, setDiffer] = createSignal<typeof DiffModule>()
  void import("@audit/web-core/docs/diff").then(setDiffer)
  const [shown, setShown] = createSignal<"changes" | "text">("changes")
  const [confirming, setConfirming] = createSignal(false)
  const restore = useMutation(() => ({
    // The text it replaces is kept as a version first, so a restore can itself be undone.
    mutationFn: async () => {
      await callApi((api) =>
        api.docs.createVersion({
          params: { docId: props.docId },
          payload: { label: t`Before restoring a version` },
        }),
      )
      return callApi((api) =>
        api.docs.restoreVersion({
          params: { docId: props.docId, versionId: props.version.id },
        }),
      )
    },
    onSuccess: () => {
      props.onRestored()
      props.onClose()
    },
  }))
  // Not read while pending: that would take the pane under the dialog off the screen.
  const version = () => (content.isPending ? undefined : content.data)
  const previous = () => (before.isPending ? undefined : before.data)
  const diff = () => {
    const lib = differ()
    const current = version()
    const earlier = previous()
    return lib === undefined ||
      current === undefined ||
      (props.previous !== undefined && earlier === undefined)
      ? undefined
      : lib.markWords(
          lib.diffLines(
            props.previous === undefined ? [] : lib.contentLines(earlier?.content),
            lib.contentLines(current.content),
          ),
        )
  }
  const changed = () => diff()?.filter((line) => line.kind !== "same").length ?? 0

  return (
    <>
      <Dialog
        open={!confirming()}
        onOpenChange={(next) => {
          if (!next && !confirming()) props.onClose()
        }}
        size="lg"
        title={props.title}
        description={props.byline}
        footer={
          <>
            <Button variant="ghost" onClick={props.onClose}>
              {t`Close`}
            </Button>
            <Show when={props.canRestore}>
              <Button
                variant="primary"
                disabled={version() === undefined}
                onClick={() => setConfirming(true)}
              >
                {t`Restore this version`}
              </Button>
            </Show>
          </>
        }
      >
        <div class="flex flex-col gap-3">
          <SegmentedControl
            label={t`Show`}
            value={shown()}
            onChange={(value) => setShown(value === "text" ? "text" : "changes")}
            options={[
              { value: "changes", label: t`Changes` },
              { value: "text", label: t`Whole version` },
            ]}
          />
          <Switch>
            <Match when={content.isError || before.isError}>
              <p role="alert" class="text-sm text-danger">
                {t`This version could not be loaded.`}
              </p>
            </Match>
            <Match when={shown() === "text" && version()}>
              {(loaded) => (
                <div class="max-h-96 overflow-y-auto rounded-lg border border-hairline px-4 py-3">
                  <Show
                    when={loaded().content}
                    fallback={<p class="text-sm text-fg-subtle">{t`This version is empty.`}</p>}
                  >
                    {(rich) => <RichTextView doc={rich()} />}
                  </Show>
                </div>
              )}
            </Match>
            <Match when={shown() === "changes" && diff()}>
              {(lines) => (
                <div class="flex flex-col gap-2">
                  <p class="text-xs text-fg-subtle">
                    {props.previous === undefined
                      ? t`The first version: everything in it is new.`
                      : changed() === 0
                        ? t`No changes to the text since the version before.`
                        : t`Changes since the version before: added lines are marked +, removed lines −, and changed lines ~ with their words marked.`}
                  </p>
                  <ol
                    aria-label={t`Changes`}
                    class="max-h-96 overflow-y-auto rounded-lg border border-hairline py-1 text-sm"
                  >
                    <For each={lines()}>
                      {(line) => (
                        <li
                          class={cx(
                            "flex gap-2 px-3 py-0.5 break-words whitespace-pre-wrap",
                            line.kind === "added" && "bg-success-tint text-fg",
                            line.kind === "removed" && "bg-danger-tint text-fg line-through",
                            line.kind === "changed" && "text-fg",
                            line.kind === "same" && "text-fg-subtle",
                          )}
                        >
                          <span aria-hidden="true" class="w-3 shrink-0 font-mono">
                            {line.kind === "added"
                              ? "+"
                              : line.kind === "removed"
                                ? "−"
                                : line.kind === "changed"
                                  ? "~"
                                  : ""}
                          </span>
                          <span class="sr-only">
                            {line.kind === "added"
                              ? t`Added:`
                              : line.kind === "removed"
                                ? t`Removed:`
                                : line.kind === "changed"
                                  ? t`Changed:`
                                  : ""}
                          </span>
                          <Show
                            when={line.kind === "changed" && line.parts}
                            fallback={
                              <span class="min-w-0">
                                {"text" in line && line.text !== "" ? line.text : " "}
                              </span>
                            }
                          >
                            {(parts) => (
                              <span class="min-w-0">
                                <For each={parts()}>
                                  {(part) =>
                                    part.kind === "added" ? (
                                      <ins class="rounded-sm bg-success-tint no-underline">
                                        <span class="sr-only">{t`added`} </span>
                                        {part.text}
                                      </ins>
                                    ) : part.kind === "removed" ? (
                                      <del class="rounded-sm bg-danger-tint">
                                        <span class="sr-only">{t`removed`} </span>
                                        {part.text}
                                      </del>
                                    ) : (
                                      part.text
                                    )
                                  }
                                </For>
                              </span>
                            )}
                          </Show>
                        </li>
                      )}
                    </For>
                  </ol>
                </div>
              )}
            </Match>
            <Match when={true}>
              <SkeletonText lines={5} />
            </Match>
          </Switch>
        </div>
      </Dialog>
      <ConfirmDialog
        open={confirming()}
        onOpenChange={setConfirming}
        title={t`Restore this version?`}
        description={t`The doc's text becomes this version's for everyone. The text now is kept as a version first, so you can go back.`}
        confirmLabel={t`Restore`}
        onConfirm={async () => {
          await restore.mutateAsync()
        }}
      />
    </>
  )
}
