/**
 * A component's settings page (`/admin/x/<id>` for the workspace, `/settings/x/<id>` for the
 * person): the form the host draws from the manifest's settings fields, then the panel the
 * component's web module draws (`settings` in `ComponentWeb`), when it declares one. A component
 * that is off, or has nothing to set in this scope, has no such page: it is not found.
 */
import type { SettingsPanelProps } from "@audit/component-sdk/web"
import { page } from "@audit/kit/recipes.ts"
import { SkeletonText } from "@audit/kit/skeleton"
import { t } from "@lingui/core/macro"
import { Match, Show, Switch } from "solid-js"
import { localized } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import { SettingsScreen } from "../settings/frame.tsx"
import { NotFound } from "../shell/route-states.tsx"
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
    if (state.status === "off") return false
    if (state.status === "ready" && !state.available) {
      if (props.scope === "user" && !state.ownSettings) return false
    }
    const settings = state.component.contributes.settings
    return settings?.[props.scope] !== undefined || settings?.panels?.includes(props.scope) === true
  }
  /** The manifest's line, else what the page is for. */
  const description = () => {
    const { state } = current()
    const own =
      state.status === "off" ? undefined : state.component.contributes.settings?.description
    if (own !== undefined) return localized(own, i18n.locale)
    return props.scope === "user"
      ? t`How ${name()} works for you.`
      : t`How ${name()} works in the workspace.`
  }
  return (
    <Switch>
      {/* Which components there are is not known yet: nothing is said about this one. */}
      <Match when={!current().listed && current().state.status === "off"}>
        <div class={page.frame}>
          <SkeletonText lines={3} />
        </div>
      </Match>
      <Match when={!has()}>
        <div class={page.frame}>
          <NotFound />
        </div>
      </Match>
      <Match when={has()}>
        {/* The frame of every settings page: its width, one line of what it changes, the phone's top bar. */}
        <SettingsScreen title={t`${name()} settings`} description={description()}>
          <div class="flex flex-col gap-8">
            <SchemaSettingsForm
              componentId={props.componentId}
              scope={props.scope}
              title={t`General`}
            />
            <Show when={panel()}>
              <ComponentSettingsPanel componentId={props.componentId} scope={props.scope} />
            </Show>
          </div>
        </SettingsScreen>
      </Match>
    </Switch>
  )
}
