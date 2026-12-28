/**
 * A component's settings page (`/admin/x/<id>` for the workspace, `/settings/x/<id>` for the
 * person): the form the host draws from the manifest's settings fields, then the panel the
 * component's web module draws (`settings` in `ComponentWeb`), when it declares one. A component
 * that is off, or has nothing to set in this scope, has no such settings.
 */
import type { SettingsPanelProps } from "@audit/component-sdk/web"
import { EmptyState } from "@audit/kit/empty"
import { PageHeader } from "@audit/kit/page"
import { page } from "@audit/kit/recipes.ts"
import { t } from "@lingui/core/macro"
import { Show } from "solid-js"
import { usePageTitle } from "../shell/page-title.ts"
import { SchemaSettingsForm } from "../store/schema-form.tsx"
import { ComponentSlot, nameOf, useComponentState } from "./component-slot.tsx"

/** The panel alone, for a page that draws its own frame (a project's settings). */
export const ComponentSettingsPanel = (props: {
  readonly componentId: string
  readonly scope: SettingsPanelProps["scope"]
  readonly projectId?: string
}) => (
  <ComponentSlot
    componentId={props.componentId}
    size="sm"
    pick={(state) => state.web.settings?.[props.scope]}
    props={{ scope: props.scope, projectId: props.projectId ?? null }}
    // The workspace's settings make it work, so they stay while it does not; the person's own stay
    // while they turned it off themselves.
    unavailable={(state) =>
      props.scope === "workspace" || (props.scope === "user" && state.ownSettings)
    }
  />
)

export const ComponentSettingsPage = (props: {
  readonly componentId: string
  readonly scope: "workspace" | "user"
}) => {
  const current = useComponentState(() => props.componentId)
  const name = () => nameOf(current().state, props.componentId)
  /** The component's web module draws a panel for this scope. */
  const panel = () => {
    const { state } = current()
    // A component that failed to load is listed: its slot says so and offers to try again.
    if (state.status === "off") return current().listed
    return state.component.contributes.settings?.panels?.includes(props.scope) === true
  }
  const has = () => {
    const { state } = current()
    if (state.status === "off") return !current().listed
    if (state.status === "ready" && !state.available) {
      if (props.scope === "user" && !state.ownSettings) return false
    }
    const settings = state.component.contributes.settings
    return settings?.[props.scope] !== undefined || settings?.panels?.includes(props.scope) === true
  }
  usePageTitle(() => (has() ? t`${name()} settings` : t`No such settings`))
  return (
    <div class={page.frame}>
      <Show
        when={has()}
        fallback={
          <EmptyState
            page
            title={t`No such settings`}
            description={t`This component is not turned on, or has nothing to set here.`}
          />
        }
      >
        <PageHeader title={t`${name()} settings`} />
        <div class="mt-6 flex flex-col gap-8">
          <SchemaSettingsForm
            componentId={props.componentId}
            scope={props.scope}
            title={t`General`}
          />
          <Show when={panel()}>
            <ComponentSettingsPanel componentId={props.componentId} scope={props.scope} />
          </Show>
        </div>
      </Show>
    </div>
  )
}
