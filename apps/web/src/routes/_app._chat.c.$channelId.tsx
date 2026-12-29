import type { ChannelId, MessageId } from "@audit/domain/ids"
import { DETAILS_TABS, type DetailsTab } from "@audit/web-core/chat/model"
import { loadChannel } from "@audit/web-core/route-data"
import { createFileRoute, Outlet, useParams } from "@tanstack/solid-router"
import { Show } from "solid-js"
import { ChannelScreen } from "../chat/channel-screen.tsx"

/** `m`: a message a link points at; `pane`: the details tab open beside the conversation. */
interface ChannelSearch {
  readonly m?: MessageId
  readonly pane?: DetailsTab
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// Not `strictSearch`: the thread below reads the same search.
const validateSearch = (search: Record<string, unknown>): ChannelSearch => ({
  ...(typeof search["m"] === "string" && UUID.test(search["m"])
    ? { m: search["m"] as MessageId }
    : {}),
  ...(DETAILS_TABS.includes(search["pane"] as DetailsTab)
    ? { pane: search["pane"] as DetailsTab }
    : {}),
})

export const Route = createFileRoute("/_app/_chat/c/$channelId")({
  staticData: { screen: true, opens: ["channel", "message"] },
  validateSearch,
  loaderDeps: ({ search }) => ({ m: search.m }),
  loader: ({ context, params, deps }) =>
    loadChannel(context.queryClient, params.channelId as ChannelId, deps.m),
  component: () => {
    const params = Route.useParams()
    const search = Route.useSearch()
    const navigate = Route.useNavigate()
    const threadId = useParams({
      strict: false,
      select: (all) => all.threadId as MessageId | undefined,
    })
    return (
      <>
        <Show when={params().channelId} keyed>
          {(channelId) => (
            <ChannelScreen
              channelId={channelId as ChannelId}
              threadId={threadId()}
              highlight={search().m}
              pane={search().pane}
              setPane={(pane) =>
                void navigate({
                  search: (previous) => ({ ...previous, pane }),
                  replace: true,
                  resetScroll: false,
                })
              }
            />
          )}
        </Show>
        <Outlet />
      </>
    )
  },
})
