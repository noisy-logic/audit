/**
 * A component's view of a project, `/p/<project>/x/<id>/<view>`, in the frame a project's own views
 * have: the breadcrumb to the project with its switcher, which keeps the same view in the project
 * switched to, the pin, the tab's name and the phone's way back. The component draws the rest.
 */
import type { ProjectViewProps } from "@audit/component-sdk/web"
import { localized } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import { useProject } from "../projects/project-context.tsx"
import { useProjectTopBar } from "../projects/project-top-bar.tsx"
import { t } from "@lingui/core/macro"
import { Show } from "solid-js"
import { usePageTitle } from "../shell/page-title.ts"
import { NotFound } from "../shell/route-states.tsx"
import { page } from "@audit/kit/recipes.ts"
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
  // No component of that id was ever listed, or it has no such view: nothing is there.
  const unknown = () => {
    const { listed, state } = current()
    if (!listed) return false
    if (state.status === "off") return state.name === null
    return (
      state.status === "ready" &&
      state.component.contributes.projectViews?.some((one) => one.id === props.view) !== true
    )
  }
  usePageTitle(() => `${unknown() ? t`Not found` : title()} · ${project().name!}`)
  useProjectTopBar({
    project: project,
    page: title,
    path: () => `x/${encodeURIComponent(props.componentId)}/${encodeURIComponent(props.view)}`,
  })
  return (
    <Show
      when={!unknown()}
      fallback={
        <div class={page.frame}>
          <NotFound back={{ href: `/p/${project().slug!}/board`, label: t`Back to the board` }} />
        </div>
      }
    >
      <ComponentProjectView
        componentId={props.componentId}
        view={props.view}
        projectId={project().id}
        projectSlug={project().slug!}
        search={props.search}
        setSearch={props.setSearch}
      />
    </Show>
  )
}
