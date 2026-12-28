import type { Icon } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { PageHeader } from "@audit/kit/page"
import { cx, page } from "@audit/kit/recipes.ts"
import { ReauthCancelled } from "@audit/web-core/reauth"
import { refusal } from "@audit/web-core/actions/run"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import ShieldOff from "lucide-solid/icons/shield-off"
import { createSignal, Show, type JSX } from "solid-js"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"

/**
 * The frame of every settings and admin page: its title and one line of what it changes, then its
 * sections stacked, at the settings width.
 */
export const SettingsScreen = (props: {
  title: string
  description?: JSX.Element
  icon?: Icon
  actions?: JSX.Element
  badge?: JSX.Element
  wide?: boolean
  /** The page puts its own content in the top bar (a project's crumb); the title stays here. */
  ownTopBar?: boolean
  children: JSX.Element
}) => {
  usePageTitle(() => props.title)
  // On phones the top bar names the page, so the heading under it is read, not shown twice.
  if (props.ownTopBar !== true)
    useTopBar({
      phone: {
        get title() {
          return props.title
        },
      },
    })
  return (
    <div class={cx(page.frame, props.wide ? page.directory : page.settings, "flex flex-col gap-6")}>
      <PageHeader
        title={props.title}
        description={props.description}
        actions={props.actions}
        badge={props.badge}
        phoneTitle={props.ownTopBar === true}
      />
      {props.children}
    </div>
  )
}

/** A page the person may open but not use: said plainly, as the page itself. */
export const NoAccess = (props: { title: string }) => {
  usePageTitle(() => props.title)
  return (
    <div class={page.frame}>
      <EmptyState
        page
        icon={ShieldOff}
        title={t`You cannot change this`}
        description={t`Ask a workspace owner or admin if you need it.`}
      />
    </div>
  )
}

/** A section's read that failed, with a retry. */
export const LoadFailed = (props: { onRetry: () => void }) => (
  <ErrorState
    title={t`This could not load`}
    description={t`Check your connection and try again.`}
    onRetry={props.onRetry}
  />
)

/**
 * Runs a change and says how it went: a success notice, or the refusal in words. A cancelled
 * confirmation says nothing. Returns whether it went through.
 */
export const applyChange = async (
  request: () => Promise<unknown>,
  success: string,
): Promise<boolean> => {
  try {
    await request()
    toast({ title: success, tone: "success" })
    return true
  } catch (error) {
    if (!(error instanceof ReauthCancelled)) toast({ title: refusal(error), tone: "error" })
    return false
  }
}

/** A pending flag around an async change, for a button's `loading`. */
export const usePending = () => {
  const [pending, setPending] = createSignal(false)
  const run = async <A,>(work: () => Promise<A>): Promise<A> => {
    setPending(true)
    try {
      return await work()
    } finally {
      setPending(false)
    }
  }
  return [pending, run] as const
}

/** Shows `children` only when `when` holds; else the no-access page. */
export const Allowed = (props: { when: boolean; title: string; children: JSX.Element }) => (
  <Show when={props.when} fallback={<NoAccess title={props.title} />}>
    {props.children}
  </Show>
)
