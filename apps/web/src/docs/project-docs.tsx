import { navIcon, navRow } from "@audit/kit/recipes.ts"
import { projectsQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { Link } from "@tanstack/solid-router"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import { For, Show } from "solid-js"

/** The projects whose docs `/docs` leads to: the active ones the person can name. */
export const useDocProjects = () => {
  const projects = useQuery(() => projectsQuery)
  // Not read while pending: the pane that asks is already on the screen and must not suspend.
  return () =>
    (projects.isPending ? [] : (projects.data ?? [])).flatMap((project) =>
      project.slug === null || project.name === null || project.status !== "active"
        ? []
        : [{ id: project.id, slug: project.slug, name: project.name }],
    )
}

/**
 * Under the workspace's own docs, where the projects' docs are: each project keeps its docs in
 * its own tree, so `/docs` names them and leads there instead of looking empty. The trees stay
 * apart because moving, dragging and creating in a tree act inside one project.
 */
export const ProjectDocs = () => {
  const listed = useDocProjects()
  return (
    <Show when={listed().length > 0}>
      <section aria-labelledby="project-docs" class="mt-3 border-t border-hairline pt-3">
        <h3 id="project-docs" class="px-1 pb-1 text-sm font-medium text-fg-subtle">
          {t`In projects`}
        </h3>
        <ul>
          <For each={listed()}>
            {(project) => (
              <li>
                <Link
                  to="/p/$slug/docs"
                  params={{ slug: project.slug }}
                  class={navRow}
                  title={project.name}
                >
                  <FolderKanban size={16} aria-hidden="true" class={navIcon} />
                  <span class="min-w-0 flex-1 truncate" dir="auto">
                    {project.name}
                  </span>
                </Link>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  )
}
