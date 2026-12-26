import { t } from "@lingui/core/macro"
import { toast } from "./toast.ts"

/** The `name` of the error a page shows when its code could not be downloaded. */
const CHUNK_ERROR = "ChunkLoadError"

export const isChunkError = (error: unknown): error is Error =>
  error instanceof Error && error.name === CHUNK_ERROR

/**
 * After an update, a tab still running the older build asks for chunks the server no longer has
 * (`vite:preloadError`). The tab offers a reload instead of reloading by itself: a reload started by
 * the person passes through the pages' unsaved-work prompts, and nothing typed is thrown away
 * behind their back. The failed import still fails, so the page shows its own error meanwhile.
 */
export const offerReloadOnStaleChunks = (
  target: Window,
  reload: () => void = () => target.location.reload(),
): void => {
  let offered = false
  target.addEventListener("vite:preloadError", (event) => {
    // The router reloads the page by itself when it recognises a failed import by its message, which
    // would drop edits only this tab holds. Under another message it leaves the error to the page
    // (`RouteError`). Vite throws this same object after the event.
    const error: unknown = event.payload
    if (error instanceof Error && error.name !== CHUNK_ERROR) {
      error.name = CHUNK_ERROR
      error.message = `Code not loaded: ${error.message}`
    }
    // Offline, the file is missing because it was never downloaded (the service worker keeps
    // heavy pages for when they are first opened), not because the app changed.
    if (!target.navigator.onLine) {
      toast({
        title: t`This page is not available offline.`,
        id: "offline-chunk",
        description: t`It opens once you are back online.`,
      })
      return
    }
    if (offered) return
    offered = true
    toast({
      title: t`A new version of the app is available.`,
      description: t`Reload the page to keep working.`,
      duration: Number.POSITIVE_INFINITY,
      action: { label: t`Reload`, onClick: reload },
    })
  })
}
