import { useLingui } from "@lingui/react/macro"
import { Copy, ExternalLink } from "lucide-react"
import { entityHref } from "@audit/web-core/entity-links"
import type { ActionGroup, EntityTarget } from "./types.ts"
import { absoluteHref, useCopyText, useGo } from "./shared.ts"

type LinkTarget = Extract<EntityTarget, { kind: "entity" } | { kind: "link" }>

/**
 * Actions for a mention or wikilink chip, derived from its resolved reference, or for a plain
 * link to a page (a tag): Open and Copy link, and Copy key for a task.
 */
export const useEntityRefActions = (target: LinkTarget | null): ReadonlyArray<ActionGroup> => {
  const { t } = useLingui()
  const go = useGo()
  const copy = useCopyText()
  if (target === null) return []
  const href =
    target.kind === "link"
      ? target.href
      : (target.linkHref ??
        entityHref(target.ref) ??
        (target.ref.restricted || target.ref.deleted ? undefined : target.href))
  if (href === undefined) return []
  const key = target.kind === "entity" ? target.ref.key : undefined

  return [
    [{ id: "open", label: t`Open`, icon: ExternalLink, run: () => go(href) }],
    [
      {
        id: "copy-link",
        label: t`Copy link`,
        icon: Copy,
        run: () => copy(absoluteHref(href), t`Link copied`),
      },
      ...(key !== undefined
        ? [{ id: "copy-key", label: t`Copy key`, run: () => copy(key, t`Key copied`) }]
        : []),
    ],
  ]
}
