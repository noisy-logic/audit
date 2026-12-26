import { t } from "@lingui/core/macro"
import type { WebFeature } from "./web-features.ts"

/** The assistant's web half: its workspace settings and each person's. */
export const assistantWebFeature: WebFeature = {
  id: "assistant",
  navigation: [
    {
      id: "admin-ai",
      group: "admin-infrastructure",
      label: () => t`AI`,
      icon: "sparkles",
      path: "/admin/ai",
      role: "admin",
      keywords: ["assistant"],
      places: ["sidebar", "palette"],
      after: "admin-maintenance",
    },
    {
      id: "settings-assistant",
      group: "account",
      label: () => t`Assistant`,
      icon: "sparkles",
      path: "/settings/assistant",
      keywords: ["ai"],
      places: ["sidebar", "palette"],
      after: "settings-editor",
    },
  ],
}
