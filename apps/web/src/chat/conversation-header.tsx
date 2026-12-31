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

interface ConversationActionsProps {
  header: ChannelHeader
  pane: DetailsTab | undefined
  actions: ReadonlyArray<MenuEntry>
  onPane: (tab: DetailsTab, from: HTMLElement) => void
}

const membersLabel = (header: ChannelHeader) =>
  plural(header.members.length, { one: "# member", other: "# members" })
const pinnedLabel = (header: ChannelHeader) =>
  header.pinCount > 0 ? t`Pinned ${header.pinCount}` : t`Pinned`

const ActionsMenu = (props: { actions: ReadonlyArray<MenuEntry>; size: "sm" | "base" }) => (
  <Menu
    placement="bottom-end"
    entries={props.actions}
    trigger={(trigger) => (
      <IconButton {...trigger} icon={Ellipsis} size={props.size} label={t`Conversation actions`} />
    )}
  />
)

/**
 * A conversation's one header row: its name and topic, the members and Pinned (each opening the
 * details on its tab) and the conversation's actions. Beside a thread or the details the buttons
 * keep only their icons, as they do in a narrow conversation; their names are still read. On phones only the name stays, for screen
 * readers: the buttons are in the top bar (`PhoneConversationActions`), as the board's are.
 */
export const ConversationHeader = (
  props: ConversationActionsProps & {
    title: string
    /** A thread or the details is open beside the conversation. */
    narrow: boolean
    phone: boolean
  },
) => {
  const channel = () => props.header.channel
  return (
    <header
      class={cx(
        "@container flex h-14.5 shrink-0 items-center gap-2 border-b border-line ps-5 pe-3",
        props.phone && "sr-only",
      )}
    >
      <span class="shrink-0 text-fg-subtle" aria-hidden="true">
        <Show when={isRoom(channel())}>
          {channel().kind === "private" ? <Lock size={18} /> : <Hash size={18} />}
        </Show>
      </span>
      <h1
        class={cx(page.compactTitle, "min-w-24 shrink truncate")}
        dir="auto"
        data-route-focus
        tabIndex={-1}
      >
        {isRoom(channel()) ? channel().name : props.title}
      </h1>
      <Show when={!props.phone}>
        <Show when={channel().topic !== ""}>
          <p
            class="min-w-0 flex-1 truncate text-sm text-fg-subtle @max-2xl:hidden"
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
          <span class={props.narrow ? "sr-only" : "@max-xl:sr-only"}>
            {membersLabel(props.header)}
          </span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={Pin}
          aria-expanded={props.pane === "pins"}
          onClick={(event) => props.onPane("pins", event.currentTarget)}
        >
          <span class={props.narrow ? "sr-only" : "@max-xl:sr-only"}>
            {pinnedLabel(props.header)}
          </span>
        </Button>
        <ActionsMenu actions={props.actions} size="sm" />
      </Show>
    </header>
  )
}

/**
 * On phones, the conversation's actions in the top bar's place for them, the members and Pinned
 * first among them: one button leaves the title the bar's room.
 */
export const PhoneConversationActions = (props: ConversationActionsProps) => {
  // The details give focus back to the button they were opened from.
  const opener = () => document.querySelector<HTMLElement>("[data-details-opener]") ?? document.body
  return (
    <Menu
      placement="bottom-end"
      entries={[
        {
          label: membersLabel(props.header),
          icon: Users,
          onSelect: () => props.onPane("members", opener()),
        },
        {
          label: pinnedLabel(props.header),
          icon: Pin,
          onSelect: () => props.onPane("pins", opener()),
        },
        { type: "separator" },
        ...props.actions,
      ]}
      trigger={(trigger) => (
        <IconButton
          {...trigger}
          icon={Ellipsis}
          label={t`Conversation actions`}
          tooltip={false}
          data-details-opener
        />
      )}
    />
  )
}
