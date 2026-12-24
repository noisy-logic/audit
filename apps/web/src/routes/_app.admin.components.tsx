import { t as tMacro } from "@lingui/core/macro"
import { createFileRoute } from "@tanstack/react-router"
import { ComponentsAdminPage } from "../components/extensions/admin/components-admin.tsx"

export const Route = createFileRoute("/_app/admin/components")({
  staticData: { crumb: () => ({ label: tMacro`Components` }) },
  component: ComponentsAdminPage,
})
