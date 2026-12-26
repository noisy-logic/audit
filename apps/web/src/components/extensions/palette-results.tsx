import { useLingui } from "@lingui/react/macro"
import { CommandGroup, CommandItem } from "@audit/ui/command.tsx"
import { componentHref, localized } from "@audit/web-core/extensions/text"
import { useComponentSearch } from "./search-results.tsx"

/** The groups in the command palette; `open` closes it and goes to the hit. */
export function ComponentPaletteResults({
  query,
  open,
}: {
  readonly query: string
  readonly open: (href: string) => void
}) {
  const { i18n } = useLingui()
  return useComponentSearch(query).map((group) => (
    <CommandGroup key={group.componentId} heading={localized(group.title, i18n.locale)}>
      {group.hits.map((hit) => (
        <CommandItem
          key={hit.id}
          value={`component-${group.componentId}-${hit.id}`}
          onSelect={() => open(componentHref(group.componentId, hit.path))}
        >
          <span className="min-w-0 truncate">{hit.title}</span>
        </CommandItem>
      ))}
    </CommandGroup>
  ))
}
