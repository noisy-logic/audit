import { LinkButton } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { page } from "@audit/kit/recipes.ts"
import { isChunkError } from "@audit/web-core/app-update"
import { errorKind } from "@audit/web-core/errors"
import { t } from "@lingui/core/macro"
import type { ErrorComponentProps } from "@tanstack/solid-router"
import { useRouter } from "@tanstack/solid-router"
import FileQuestion from "lucide-solid/icons/file-question-mark"
import { createEffect, createSignal, on, onCleanup } from "solid-js"
import { useOnline } from "../lib/reactive.ts"
import { usePageTitle } from "./page-title.ts"
import { useTopBar } from "./top-bar.tsx"

/** What went wrong, in the reader's words, for a page that could not load. */
const describe = (error: unknown, online: boolean) => {
  if (!online || errorKind(error) === "network") {
    // A page whose code was never downloaded says so in the words of the offline notice.
    return isChunkError(error)
      ? {
          title: t`This page is not available offline.`,
          description: t`This page has not been opened on this device yet. It opens once you are back online.`,
        }
      : {
          title: t`You are offline`,
          description: t`The page loads again as soon as the connection is back.`,
        }
  }
  if (errorKind(error) === "forbidden") {
    return {
      title: t`You don't have access to this page`,
      description: t`Ask someone who manages it to share it with you.`,
    }
  }
  if (errorKind(error) === "notFound") {
    return {
      title: t`Not found`,
      description: t`It may have been deleted or moved.`,
    }
  }
  return {
    title: t`This page could not load`,
    description: t`Something went wrong on our side. Try again in a moment.`,
  }
}

/**
 * A page that failed to load, in place of the page: what happened and "Try again". Offline it says
 * so, and it loads the page again by itself as soon as the connection is back.
 */
export const RouteError = (props: ErrorComponentProps) => {
  const router = useRouter()
  const online = useOnline()
  const text = () => describe(props.error, online())
  usePageTitle(() => text().title)
  const retry = () => {
    props.reset()
    void router.invalidate()
  }
  createEffect(
    on(online, (now, before) => {
      if (now && before === false) retry()
    }),
  )
  return (
    <div class={page.frame}>
      <ErrorState page title={text().title} description={text().description} onRetry={retry} />
    </div>
  )
}

/**
 * A page opened offline whose data never came: in place of its skeleton, it says the page is not
 * available offline, under the page's own name. The page draws itself once the connection is back.
 */
export const OfflinePage = (props: { title: string }) => {
  usePageTitle(() => props.title)
  useTopBar({
    phone: {
      get title() {
        return props.title
      },
    },
  })
  return (
    <div class={page.frame}>
      <ErrorState
        page
        title={t`This page is not available offline.`}
        description={t`It opens once you are back online.`}
      />
    </div>
  )
}

/**
 * Whether a read failed because there is nothing there for this person: deleted, never shared, or
 * an address no item can have (an id the client cannot even send). Shown as not found alike, so
 * none of them tells the others apart.
 */
export const isMissing = (error: unknown): boolean => {
  const kind = errorKind(error)
  return (
    kind === "notFound" ||
    kind === "forbidden" ||
    (typeof error === "object" && error !== null && "_tag" in error && error._tag === "SchemaError")
  )
}

const [shown, setShown] = createSignal(0)

/** Whether a not-found state is on the screen: the phone's tab bar then marks no tab. */
export const notFoundShown = () => shown() > 0

interface NotFoundProps {
  /** The one way back; Home when not given. */
  readonly back?: { readonly href: string; readonly label: string }
}

/**
 * The one "not found" of the app, inside a page that has its own frame: an address with no page,
 * or an item that is not there (deleted, moved, never shared).
 */
export const NotFound = (props: NotFoundProps) => {
  setShown((count) => count + 1)
  onCleanup(() => setShown((count) => count - 1))
  usePageTitle(() => t`Not found`)
  useTopBar({ phone: { title: t`Not found` } })
  return (
    <EmptyState
      page
      icon={FileQuestion}
      title={t`Not found`}
      description={t`It may have been deleted or moved.`}
      actions={
        <LinkButton href={props.back?.href ?? "/"}>{props.back?.label ?? t`Go to Home`}</LinkButton>
      }
    />
  )
}

/** `NotFound` as a whole page, for an address the app has no page for. */
export const NotFoundPage = () => (
  <div class={page.frame}>
    <NotFound />
  </div>
)
