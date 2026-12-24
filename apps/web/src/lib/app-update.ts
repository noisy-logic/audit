import { t } from "@lingui/core/macro"
import { toast } from "sonner"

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
  target.addEventListener("vite:preloadError", () => {
    if (offered) return
    offered = true
    toast(t`A new version of the app is available.`, {
      description: t`Reload the page to keep working.`,
      duration: Number.POSITIVE_INFINITY,
      action: { label: t`Reload`, onClick: reload },
    })
  })
}
