import { createFileRoute, Outlet } from "@tanstack/solid-router"
import { Show } from "solid-js"
import { projectScope } from "../docs/scope.ts"
import { DocsWorkspace, loadDocsWorkspace } from "../docs/lazy-workspace.ts"
import { projectRights, useProject } from "../projects/project-context.tsx"

/** A project's docs. */
export const Route = createFileRoute("/_app/p/$slug/docs")({
  loader: () => void loadDocsWorkspace(),
  component: () => {
    const project = useProject()
    return (
      <Show when={project().slug} keyed>
        {(slug) => (
          <>
            <DocsWorkspace
              scope={projectScope({ id: project().id, slug })}
              scopeTitle={project().name ?? slug}
              writable={projectRights(project()).write}
            />
            <Outlet />
          </>
        )}
      </Show>
    )
  },
})
