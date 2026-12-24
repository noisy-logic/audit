import { Badge } from "@audit/ui/badge.tsx"

/**
 * The app's one project key chip, e.g. `ENG`: outlined, monospaced, muted. Use it wherever a key
 * stands beside a name (headers, tables, cards, menus); the sidebar's rail tile is its icon-sized
 * form (`ProjectKeyTile`).
 */
export function ProjectKey({
  value,
  className,
}: {
  readonly value: string
  readonly className?: string
}) {
  return (
    <Badge variant="outline" className={`font-mono text-fg-muted ${className ?? ""}`}>
      {value}
    </Badge>
  )
}
