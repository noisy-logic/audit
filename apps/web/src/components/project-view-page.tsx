/**
 * A component's view of a project, `/p/<project>/x/<id>/<view>`, in the frame a project's own views
 * have: the breadcrumb to the project with its switcher, which keeps the same view in the project
 * switched to, the pin, the tab's name and the phone's way back. The component draws the rest.
 */
import type { ProjectViewProps } from "@audit/component-sdk/web"
import { Breadcrumbs } from "@audit/kit/page"
import { localized } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import { projectSwitcher } from "@audit/web-core/project-path"
import { projectsQuery } from "@audit/web-core/queries"
import { pinnedProjects, setPinned } from "@audit/web-core/sidebar"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import { createMemo } from "solid-js"
import { fromStore } from "../lib/reactive.ts"
import { useProject } from "../projects/project-context.tsx"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"
import { nameOf, useComponentState } from "./component-slot.tsx"
import { ComponentProjectView } from "./places.tsx"

export const ComponentProjectViewPage = (props: {
  readonly componentId: string
  readonly view: string
  readonly search: string
  readonly setSearch: ProjectViewProps["setSearch"]
}) => {
  const project = useProject()
  const current = useComponentState(() => props.componentId)
  /** The view's title from the manifest; the component's name until it is known. */
  const title = () => {
    const { state } = current()
    const view =
      state.status === "off"
        ? undefined
        : state.component.contributes.projectViews?.find((one) => one.id === props.view)
    return view === undefined
      ? nameOf(state, props.componentId)
      : localized(view.title, i18n.locale)
  }
  usePageTitle(() => `${title()} · ${project().name!}`)
  const projects = useQuery(() => projectsQuery)
  const switcher = createMemo(() =>
    projectSwitcher(
      projects.data ?? [],
      project().slug,
      `x/${encodeURIComponent(props.componentId)}/${encodeURIComponent(props.view)}`,
    ),
  )
  const pinned = fromStore(pinnedProjects)
  useTopBar({
    crumbs: () => (
      <Breadcrumbs
        label={t`Breadcrumb`}
        type={{ label: t`Projects`, href: "/projects", icon: FolderKanban }}
        object={project().name!}
        objectHref={`/p/${project().slug!}/board`}
        page={title()}
        siblings={switcher().siblings}
        jumpTo={switcher().jumpTo}
        switchLabel={t`Switch project`}
        starred={pinned().includes(project().id)}
        onStarredChange={(next) => setPinned(project().id, next)}
        starLabel={t`Pin to the sidebar`}
      />
    ),
    phone: {
      get title() {
        return project().name!
      },
      back: { label: t`Projects`, href: "/projects" },
    },
  })
  return (
    <ComponentProjectView
      componentId={props.componentId}
      view={props.view}
      projectId={project().id}
      projectSlug={project().slug!}
      search={props.search}
      setSearch={props.setSearch}
    />
  )
}
