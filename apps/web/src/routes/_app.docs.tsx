import { createFileRoute, Outlet } from "@tanstack/solid-router"
import { t } from "@lingui/core/macro"
import { SPACE_SCOPE } from "../docs/scope.ts"
import { DocsWorkspace, loadDocsWorkspace } from "../docs/lazy-workspace.ts"

/** The workspace's own docs (the space), outside any project. */
export const Route = createFileRoute("/_app/docs")({
  loader: () => void loadDocsWorkspace(),
  component: () => (
    <>
      <DocsWorkspace scope={SPACE_SCOPE} scopeTitle={t`Workspace`} writable />
      <Outlet />
    </>
  ),
})
