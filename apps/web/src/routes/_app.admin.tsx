import { t as tMacro } from "@lingui/core/macro"
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router"
import { isWorkspaceAdmin } from "@audit/domain/roles"
import { PageBody } from "../components/feedback.tsx"

/**
 * Owners and admins only; everyone else is sent to the home page. The sidebar's admin view lists
 * the pages; each uses the settings column shared with project and personal settings.
 */
export const Route = createFileRoute("/_app/admin")({
  beforeLoad: ({ context }) => {
    if (!isWorkspaceAdmin(context.me.role)) throw redirect({ to: "/" })
  },
  staticData: { crumb: () => ({ label: tMacro`Admin console`, to: "/admin" }) },
  component: AdminLayout,
})

function AdminLayout() {
  return (
    <PageBody width="settings">
      <Outlet />
    </PageBody>
  )
}
