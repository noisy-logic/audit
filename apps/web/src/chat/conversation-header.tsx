import type { ChannelHeader } from "@audit/domain/chat/schema"
import { Button, IconButton } from "@audit/kit/button"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import { cx, page } from "@audit/kit/recipes.ts"
import { isRoom, type DetailsTab } from "@audit/web-core/chat/model"
import { plural, t } from "@lingui/core/macro"
import Ellipsis from "lucide-solid/icons/ellipsis"
import Hash from "lucide-solid/icons/hash"
import Lock from "lucide-solid/icons/lock"
import Pin from "lucide-solid/icons/pin"
import Users from "lucide-solid/icons/users"
import { Show } from "solid-js"

/**
 * A conversation's one header row: its name and topic, the members and Pinned (each opening the
 * details on its tab) and the conversation's actions. Beside a thread or the details the buttons
 * keep only their icons; their names are still read.
 */
export const ConversationHeader = (props: {
  header: ChannelHeader
  title: string
  pane: DetailsTab | undefined
  /** A thread or the details is open beside the conversation. */
  narrow: boolean
  actions: ReadonlyArray<MenuEntry>
  onPane: (tab: DetailsTab, from: HTMLElement) => void
}) => {
  const channel = () => props.header.channel
  return (
    <header class="flex h-14.5 shrink-0 items-center gap-2 border-b border-line ps-5 pe-3 max-md:h-12 max-md:ps-4">
      <span class="shrink-0 text-fg-subtle max-md:hidden" aria-hidden="true">
        <Show when={isRoom(channel())}>
          {channel().kind === "private" ? <Lock size={18} /> : <Hash size={18} />}
        </Show>
      </span>
      <h1
        class={cx(page.compactTitle, "min-w-24 shrink truncate max-md:sr-only")}
        dir="auto"
        data-route-focus
        tabIndex={-1}
      >
        {isRoom(channel()) ? channel().name : props.title}
      </h1>
      <Show when={channel().topic !== ""}>
        <p
          class="min-w-0 flex-1 truncate text-sm text-fg-subtle max-lg:hidden"
          dir="auto"
          title={channel().topic}
        >
          {channel().topic}
        </p>
      </Show>
      <span class="flex-1" />
      <Button
        size="sm"
        variant="ghost"
        icon={Users}
        data-details-opener
        aria-expanded={props.pane === "members"}
        onClick={(event) => props.onPane("members", event.currentTarget)}
      >
        <span class={props.narrow ? "sr-only" : ""}>
          {plural(props.header.members.length, { one: "# member", other: "# members" })}
        </span>
      </Button>
      <Button
        size="sm"
        variant="ghost"
        icon={Pin}
        collapse
        aria-expanded={props.pane === "pins"}
        onClick={(event) => props.onPane("pins", event.currentTarget)}
      >
        <span class={props.narrow ? "sr-only" : ""}>
          {props.header.pinCount > 0 ? t`Pinned ${props.header.pinCount}` : t`Pinned`}
        </span>
      </Button>
      <Menu
        placement="bottom-end"
        entries={props.actions}
        trigger={(trigger) => (
          <IconButton {...trigger} icon={Ellipsis} size="sm" label={t`Conversation actions`} />
        )}
      />
    </header>
  )
}
