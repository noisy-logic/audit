import { t } from "@lingui/core/macro"
import { toast } from "sonner"
// Lingui's global instance, the one the app activates (see `src/i18n.ts`).
import { i18n } from "@lingui/core"
import { knownComponents } from "@audit/web-core/extensions/known"
import { localized } from "@audit/web-core/extensions/text"
import type { SlashItem } from "@audit/web-core/editor/slash"
import { markdownForPaste } from "@audit/web-core/editor/markdown-clipboard"
import { hostFor } from "./host-context.tsx"
import { loadComponentWeb } from "./loader.ts"

const messageOf = (error: unknown) =>
  error instanceof Error && error.message !== "" ? error.message : String(error)

/**
 * The slash commands of enabled components, after the editor's own. Choosing one removes the typed
 * `/query`, loads the component, runs its command and inserts the Markdown it resolves to at the
 * cursor; a command that fails says so in a toast and changes nothing.
 */
export const componentSlashItems = (): ReadonlyArray<SlashItem> =>
  knownComponents().flatMap((component) =>
    (component.contributes.slashCommands ?? []).map((command): SlashItem => {
      const title = localized(command.title, i18n.locale)
      return {
        key: `component:${component.id}:${command.id}`,
        title,
        keywords: [...(command.keywords ?? []), component.name.toLowerCase()],
        run: (editor, range) => {
          editor.chain().focus().deleteRange(range).run()
          const name = component.name
          void (async () => {
            const web = await loadComponentWeb(component)
            const run = web.slashCommands?.[command.id]
            const host = hostFor(component.id)
            if (run === undefined || host === null) {
              throw new Error(t`Its web module has no command ${command.id}.`)
            }
            return run(host)
          })().then(
            (markdown) => {
              if (markdown === null || editor.isDestroyed) return
              const doc = markdownForPaste(markdown)
              if (doc === null) {
                toast.error(t`${name} returned text this doc cannot hold.`)
                return
              }
              editor
                .chain()
                .focus()
                .insertContent(doc.content ?? [])
                .run()
            },
            (error: unknown) => toast.error(t`${title} (${name}) failed: ${messageOf(error)}`),
          )
        },
      }
    }),
  )
