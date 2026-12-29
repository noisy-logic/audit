import type { InstalledComponent } from "@audit/domain/components/schema"
import { Button } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { EmptyState } from "@audit/kit/empty"
import { SkeletonText } from "@audit/kit/skeleton"
import { callApi } from "@audit/web-core/api"
import { formatDateTime } from "@audit/web-core/time"
import { plural, t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import CircleCheck from "lucide-solid/icons/circle-check"
import { For, Show } from "solid-js"
import { applyChange, LoadFailed, usePending } from "../settings/frame.tsx"

const backlogKey = (id: string) => ["admin", "components", id, "events"] as const

/** Made here, not in the dialog: the query keeps its last `queryFn`, and with it what it closes over. */
const backlogQuery = (id: string) => ({
  queryKey: backlogKey(id),
  queryFn: () => callApi((api) => api.componentsAdmin.events({ params: { id: id as never } })),
})

/**
 * A component's durable events, for the owner: how many wait for it, and those its handler failed
 * on at every attempt, each with the last error, to put back in its queue one by one or all.
 * Later events about the same item wait behind a failed one, so the page says that too.
 */
export const ComponentEventsDialog = (props: {
  component: InstalledComponent | null
  onClose: () => void
}) => {
  const queryClient = useQueryClient()
  const id = () => props.component?.id ?? ""
  const backlog = useQuery(() => ({
    ...backlogQuery(id()),
    enabled: props.component !== null,
  }))
  // Not read while pending: that would take the components page under the dialog off the screen.
  const loaded = () => (backlog.isPending ? undefined : backlog.data)
  const [retrying, retry] = usePending()
  const retryEvents = (eventId?: string) =>
    void retry(() =>
      applyChange(
        () =>
          callApi((api) =>
            api.componentsAdmin.retryEvents({
              params: { id: id() as never },
              payload: eventId === undefined ? {} : { eventId: eventId as never },
            }),
          ).then(() => queryClient.invalidateQueries({ queryKey: backlogKey(id()) })),
        eventId === undefined ? t`Failed events are queued again` : t`The event is queued again`,
      ),
    )

  return (
    <Dialog
      open={props.component !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t`Events of ${props.component?.name ?? ""}`}
      description={t`Changes in the workspace the component reacts to. A failed one holds back later ones about the same item until it is retried.`}
      size="lg"
      footer={
        <>
          <Show when={(loaded()?.failed.length ?? 0) > 1}>
            <Button loading={retrying()} onClick={() => retryEvents()}>
              {t`Retry all`}
            </Button>
          </Show>
          <Button variant="primary" onClick={props.onClose}>
            {t`Done`}
          </Button>
        </>
      }
    >
      <Show
        when={!backlog.isError}
        fallback={<LoadFailed onRetry={() => void backlog.refetch()} />}
      >
        <Show when={loaded()} fallback={<SkeletonText lines={3} />}>
          {(data) => (
            <div class="flex flex-col gap-3">
              <p class="text-base text-fg" role="status">
                {plural(data().waiting, {
                  0: "Nothing waits to be handled.",
                  one: "# event waits to be handled.",
                  other: "# events wait to be handled.",
                })}
              </p>
              <Show
                when={data().failed.length > 0}
                fallback={
                  <EmptyState
                    size="sm"
                    icon={CircleCheck}
                    title={t`No failed events`}
                    description={t`Every event was handled.`}
                  />
                }
              >
                <ul
                  class="flex flex-col divide-y divide-hairline rounded-md border border-hairline"
                  aria-label={t`Failed events`}
                >
                  <For each={data().failed}>
                    {(event) => (
                      <li class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
                        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span class="font-mono text-base break-all text-fg">{event.type}</span>
                          <span class="text-sm text-fg-subtle">
                            {failedText(event.attempts, formatDateTime(event.failedAt))}
                          </span>
                          <Show when={event.error}>
                            <span class="text-sm break-words text-danger">{event.error}</span>
                          </Show>
                        </div>
                        <Button
                          loading={retrying()}
                          onClick={() => retryEvents(event.eventId)}
                          aria-label={t`Retry ${event.type}, failed ${formatDateTime(event.failedAt)}`}
                        >
                          {t`Retry`}
                        </Button>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </div>
          )}
        </Show>
      </Show>
    </Dialog>
  )
}

const failedText = (attempts: number, when: string) =>
  plural(attempts, {
    one: `Failed after # attempt, ${when}`,
    other: `Failed after # attempts, ${when}`,
  })
