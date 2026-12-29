import type { ProjectSummary } from "@audit/domain/projects/schema"
import { Breadcrumbs } from "@audit/kit/page"
import { projectSwitcher } from "@audit/web-core/project-path"
import { projectsQuery } from "@audit/web-core/queries"
import { pinnedProjects, setPinned } from "@audit/web-core/sidebar"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import { createMemo, type Accessor, type JSX } from "solid-js"
import { fromStore } from "../lib/reactive.ts"
import { useTopBar } from "../shell/top-bar.tsx"

/**
 * The top bar of every page of a project, the board's: "Projects / Engineering ⌃⌄ ☆ / Board",
 * the switcher keeping the same page in the project switched to, and on phones the project's
 * name with the way back to Projects.
 */
export const useProjectTopBar = (options: {
  readonly project: Accessor<Pick<ProjectSummary, "id" | "name" | "slug">>
  /** The page's name after the project ("Board", "Settings"). */
  readonly page: Accessor<JSX.Element>
  /** The page below `/p/<slug>/` ("board", "settings"), kept when switching project. */
  readonly path: Accessor<string>
  /** The page's own address when `after` goes deeper, and those deeper steps (`<li>` items). */
  readonly pageHref?: Accessor<string | undefined>
  readonly after?: () => JSX.Element
  /** On phones, in place of the project's name (which it should show): the board's switch. */
  readonly phoneTitle?: () => JSX.Element
  readonly actions?: () => JSX.Element
}) => {
  const projects = useQuery(() => projectsQuery)
  const switcher = createMemo(() =>
    projectSwitcher(projects.data ?? [], options.project().slug, options.path()),
  )
  const pinned = fromStore(pinnedProjects)
  useTopBar({
    crumbs: () => (
      <Breadcrumbs
        label={t`Breadcrumb`}
        type={{ label: t`Projects`, href: "/projects", icon: FolderKanban }}
        object={options.project().name!}
        objectHref={`/p/${options.project().slug!}/board`}
        page={options.page()}
        pageHref={options.pageHref?.()}
        after={options.after?.()}
        siblings={switcher().siblings}
        jumpTo={switcher().jumpTo}
        switchLabel={t`Switch project`}
        starred={pinned().includes(options.project().id)}
        onStarredChange={(next) => setPinned(options.project().id, next)}
        starLabel={t`Pin to the sidebar`}
      />
    ),
    ...(options.actions === undefined ? {} : { actions: options.actions }),
    phone: {
      get title() {
        return options.project().name!
      },
      back: { label: t`Projects`, href: "/projects" },
      ...(options.phoneTitle === undefined ? {} : { titleSlot: options.phoneTitle }),
    },
  })
}
