import { LinkButton } from "@audit/kit/button"
import { EmptyState, ErrorState } from "@audit/kit/empty"
import { page } from "@audit/kit/recipes.ts"
import { isChunkError } from "@audit/web-core/app-update"
import { errorKind } from "@audit/web-core/errors"
import { t } from "@lingui/core/macro"
import type { ErrorComponentProps } from "@tanstack/solid-router"
import { useRouter } from "@tanstack/solid-router"
import FileQuestion from "lucide-solid/icons/file-question-mark"
import { createEffect, on } from "solid-js"
import { useOnline } from "../lib/reactive.ts"
import { usePageTitle } from "./page-title.ts"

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

/** An address the app has no page for. */
export const NotFoundPage = () => {
  usePageTitle(() => t`Page not found`)
  return (
    <div class={page.frame}>
      <EmptyState
        page
        icon={FileQuestion}
        title={t`Page not found`}
        description={t`The address may be mistyped, or the page was moved.`}
        actions={<LinkButton href="/projects">{t`Go to projects`}</LinkButton>}
      />
    </div>
  )
}
