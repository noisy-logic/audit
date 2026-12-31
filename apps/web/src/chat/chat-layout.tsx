/**
 * Chat fills the page without padding: the conversation list beside whatever is open. Where the
 * room is too small for both (a phone, a tablet with the sidebar open, half a screen) the list is
 * the `/chat` page itself, and each conversation, thread or details is a page of its own.
 */
import { createMedia, PHONE } from "@audit/kit/media.ts"
import { Breadcrumbs } from "@audit/kit/page"
import { cx } from "@audit/kit/recipes.ts"
import { t } from "@lingui/core/macro"
import { useRouterState } from "@tanstack/solid-router"
import MessagesSquare from "lucide-solid/icons/messages-square"
import { createSignal, onCleanup, onMount, Show, type JSX } from "solid-js"
import { usePageTitle } from "../shell/page-title.ts"
import { useSidebarRail } from "../shell/sidebar-rail.ts"
import { useTopBar } from "../shell/top-bar.tsx"
import { ChannelList } from "./channel-list.tsx"
import { RoomContext } from "./chat-data.ts"

/** The list's width beside a conversation (`lg:w-72`), and the least a conversation is read in. */
const LIST = 288
const CONVERSATION_MIN = 440

/** The list as the page: the top bar names it, as it does every other list. */
const ListPage = () => {
  // `ChatIndex`, which names the page where the list sits beside it, is not drawn here.
  usePageTitle(() => t`Chat`)
  useTopBar({
    crumbs: () => (
      <Breadcrumbs
        label={t`Breadcrumb`}
        type={{ label: t`Chat`, href: "/chat", icon: MessagesSquare }}
      />
    ),
    phone: { title: t`Chat` },
  })
  return <ChannelList class="flex-1" />
}

export const ChatLayout = (props: { children: JSX.Element }) => {
  const phone = createMedia(PHONE)
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const onList = () => pathname().replace(/\/$/, "") === "/chat"
  // The container decides, not the window: at 768 px with the sidebar open, a list beside the
  // conversation left it 252 px and pushed its buttons off the edge.
  const [width, setWidth] = createSignal<number>()
  const roomy = () => !phone() && (width() ?? Number.POSITIVE_INFINITY) >= LIST + CONVERSATION_MIN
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
  let root: HTMLDivElement | undefined
  onMount(() => {
    const frame = requestAnimationFrame(() => setListed(true))
    onCleanup(() => cancelAnimationFrame(frame))
    if (root === undefined) return
    if (root.offsetWidth > 0) setWidth(root.offsetWidth)
    const resized = new ResizeObserver(([entry]) => {
      const next = entry?.contentBoxSize[0]?.inlineSize
      // Zero is a moment out of the page, not a width: taken, it swapped the list in and out.
      if (next !== undefined && next > 0) setWidth(next)
    })
    resized.observe(root)
    onCleanup(() => resized.disconnect())
  })
  return (
    <RoomContext.Provider value={roomy}>
      {/* On a short window the page scrolls: a conversation is then as tall as the window, its
          header and composer in view around the timeline; the list alone scrolls with the page. */}
      <div
        ref={(element) => (root = element)}
        class={cx(
          "flex min-h-0 flex-1",
          (roomy() || !onList()) && "short:h-(--board-short) short:flex-none",
        )}
      >
        <Show when={roomy() && !(narrow() && paneOpen())}>
          <Show
            when={listed()}
            fallback={<div class="w-64 shrink-0 border-e border-line lg:w-72" />}
          >
            <ChannelList class="w-64 shrink-0 border-e border-line lg:w-72" />
          </Show>
        </Show>
        <div class="flex min-h-0 min-w-0 flex-1 flex-col">
          <Show when={!roomy() && onList()} fallback={props.children}>
            <ListPage />
          </Show>
        </div>
      </div>
    </RoomContext.Provider>
  )
}
