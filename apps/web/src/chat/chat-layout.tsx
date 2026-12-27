/**
 * Chat fills the page without padding: the conversation list beside whatever is open. On phones
 * the list is the `/chat` page itself, and each conversation, thread or details is a page with
 * Back.
 */
import { createMedia, PHONE } from "@audit/kit/media.ts"
import { useRouterState } from "@tanstack/solid-router"
import { createSignal, onCleanup, onMount, Show, type JSX } from "solid-js"
import { useSidebarRail } from "../shell/sidebar-rail.ts"
import { ChannelList } from "./channel-list.tsx"

export const ChatLayout = (props: { children: JSX.Element }) => {
  const phone = createMedia(PHONE)
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const onList = () => pathname().replace(/\/$/, "") === "/chat"
  // A thread or the details beside a conversation: the conversation keeps room to be read. The
  // sidebar gives way to its rail (below 1280 px, the shell's rule), and below 1440 px the list
  // of conversations goes too; the switcher at the top still reaches every conversation.
  const paneOpen = useRouterState({
    select: (state) =>
      /^\/c\/[^/]+\/t\//.test(state.location.pathname) ||
      (/^\/c\/[^/]+\/?$/.test(state.location.pathname) && "pane" in state.location.search),
  })
  const narrow = createMedia("(max-width: 89.99rem)")
  useSidebarRail(paneOpen)
  // Beside a conversation, the list comes a frame after it, in a task of its own: drawn with the
  // page, the two were one long freeze. Its column is there from the start.
  const [listed, setListed] = createSignal(false)
  onMount(() => {
    const frame = requestAnimationFrame(() => setListed(true))
    onCleanup(() => cancelAnimationFrame(frame))
  })
  return (
    <div class="flex min-h-0 flex-1">
      <Show when={!phone() && !(narrow() && paneOpen())}>
        <Show when={listed()} fallback={<div class="w-64 shrink-0 border-e border-line lg:w-72" />}>
          <ChannelList class="w-64 shrink-0 border-e border-line lg:w-72" />
        </Show>
      </Show>
      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
        <Show when={phone() && onList()} fallback={props.children}>
          <ChannelList class="flex-1" />
        </Show>
      </div>
    </div>
  )
}
