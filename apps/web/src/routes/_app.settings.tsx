import { t as tMacro } from "@lingui/core/macro"
import { createFileRoute, Outlet } from "@tanstack/react-router"
import { PageBody } from "../components/feedback.tsx"

/** Account settings. The sidebar's settings view lists the pages; each is a form-width column. */
export const Route = createFileRoute("/_app/settings")({
  staticData: { crumb: () => ({ label: tMacro`Settings`, to: "/settings/profile" }) },
  component: SettingsLayout,
})

function SettingsLayout() {
  return (
    <PageBody width="form">
      <Outlet />
    </PageBody>
  )
}
