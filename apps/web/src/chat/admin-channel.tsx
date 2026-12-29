/**
 * A member's private channel as a workspace administrator reads it: read-only, under a notice that
 * the access is logged. Direct messages are never reachable here.
 */
import type { ChannelId } from "@audit/domain/ids"
import { Banner } from "@audit/kit/banner"
import { EmptyState } from "@audit/kit/empty"
import { cx, page } from "@audit/kit/recipes.ts"
import { SkeletonText } from "@audit/kit/skeleton"
import { adminChannelQuery } from "@audit/web-core/chat/queries"
import { adminChannelWindow } from "@audit/web-core/chat/window"
import { Breadcrumbs } from "@audit/kit/page"
import { plural, t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { useRouter } from "@tanstack/solid-router"
import Lock from "lucide-solid/icons/lock"
import ShieldX from "lucide-solid/icons/shield-x"
import Users from "lucide-solid/icons/users"
import { Show } from "solid-js"
import { RichTextScopeContext } from "../editor/index.ts"
import { hasScreen } from "../shell/nav.ts"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"
import { useMe } from "./chat-data.ts"
import { Timeline } from "./timeline.tsx"

export const AdminChannelPage = (props: { channelId: ChannelId }) => {
  const header = useQuery(() => adminChannelQuery(props.channelId))
  const me = useMe()
  const window = adminChannelWindow(props.channelId)
  void window.open()
  // Not read while pending: the title and the top bar belong to the shell, which would leave the
  // screen until the channel is in.
  const loaded = () => (header.isPending ? undefined : header.data)
  const name = () => loaded()?.channel.name ?? t`Private channel`
  usePageTitle(name)
  // The members page is where an administrator chooses the channel; linked once it exists.
  const members = hasScreen(useRouter(), "/admin/members")
    ? { label: t`Members`, href: "/admin/members" }
    : undefined
  useTopBar({
    crumbs:
      members === undefined
        ? undefined
        : () => (
            <Breadcrumbs
              label={t`Breadcrumb`}
              type={{ ...members, icon: Users }}
              object={`#${name()}`}
            />
          ),
    phone: {
      get title() {
        return name()
      },
      back: members,
    },
  })
  return (
    <Show
      when={loaded()}
      fallback={
        <Show when={header.isError} fallback={<SkeletonText lines={6} class="p-6" />}>
          <div class={page.frame}>
            <EmptyState
              page
              icon={ShieldX}
              title={t`This channel can’t be read`}
              description={t`Only private channels can be opened here, never direct messages.`}
            />
          </div>
        </Show>
      }
    >
      {(data) => (
        <RichTextScopeContext.Provider value={{ docId: null, within: null, canResolve: false }}>
          <div class="flex min-h-0 flex-1 flex-col">
            <header class="flex h-14.5 shrink-0 items-center gap-2 border-b border-line ps-5 pe-3 max-md:h-12">
              <Lock size={18} class="shrink-0 text-fg-subtle" aria-hidden="true" />
              <h1
                class={cx(page.compactTitle, "min-w-0 truncate")}
                dir="auto"
                data-route-focus
                tabIndex={-1}
              >
                {data().channel.name}
              </h1>
              <span class="text-sm text-fg-subtle">
                {plural(data().members.length, { one: "# member", other: "# members" })}
              </span>
            </header>
            <Banner tone="warning" class="m-3 mb-0">
              {t`You are reading this private channel as an administrator. Access is logged.`}
            </Banner>
            <Timeline
              window={window}
              title={`#${data().channel.name}`}
              meId={me()?.userId ?? ""}
              meName={me()?.displayName ?? ""}
              lastReadId={null}
              noUnread
              readOnly
            />
          </div>
        </RichTextScopeContext.Provider>
      )}
    </Show>
  )
}
