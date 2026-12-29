import type { SettingsPanelProps } from "@audit/component-sdk/web"
import { useComponent } from "@audit/component-sdk/web/solid"
import { texts } from "./texts.ts"

/** Under the greeting field the host draws: what the setting changes. */
export const WorkspacePanel = (_props: SettingsPanelProps) => {
  const t = useComponent().messages(texts)
  return <p class="x:text-sm">{t("panel")}</p>
}
