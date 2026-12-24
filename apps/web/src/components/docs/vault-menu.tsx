import { useLingui } from "@lingui/react/macro"
import { FolderArchive } from "lucide-react"
import type { EntityId } from "@audit/domain/ids"
import { Button } from "@audit/ui/button.tsx"
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
} from "@audit/ui/menu.tsx"
import { useVaultExport } from "./vault-export.ts"

interface VaultMenuProps {
  /** The project whose docs export; `null` in the space, which exports the whole workspace. */
  readonly projectId: EntityId | null
  readonly onImport: () => void
}

/** Docs tree menu: import an Obsidian vault here, or export these docs as one. */
export const VaultMenu = ({ projectId, onImport }: VaultMenuProps) => {
  const { t } = useLingui()
  const exportVault = useVaultExport()
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="text-fg-muted"
            aria-label={t`Vault import and export`}
          />
        }
      >
        <FolderArchive aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="end" className="w-64">
        <MenuItem onClick={onImport}>{t`Import vault…`}</MenuItem>
        <MenuSeparator />
        <MenuGroup>
          <MenuLabel>
            {projectId === null ? t`Export the workspace as a vault` : t`Export project vault`}
          </MenuLabel>
          <MenuItem onClick={() => exportVault(projectId, "portable")}>
            {t`Obsidian vault (.zip)`}
          </MenuItem>
          <MenuItem onClick={() => exportVault(projectId, "lossless")}>
            {t`Lossless vault for re-import (.zip)`}
          </MenuItem>
        </MenuGroup>
      </MenuContent>
    </Menu>
  )
}
