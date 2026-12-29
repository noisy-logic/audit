/**
 * A component's page, `/x/<id>/<path>`: the host draws the frame (title, breadcrumb back to the
 * component's home, the tab's name) and the component draws the rest through its page slot. The
 * page path picks the manifest page (`matchPage`); the component may set a better title (a
 * note's name) with `setTitle`.
 */
import type { PageProps } from "@audit/component-sdk/web"
import { Breadcrumbs, PageHeader } from "@audit/kit/page"
import { page as pageRecipe } from "@audit/kit/recipes.ts"
import { localized, matchPage, componentHref } from "@audit/web-core/extensions/text"
import { i18n } from "@audit/web-core/i18n"
import { t } from "@lingui/core/macro"
import { createMemo, createSignal, Show } from "solid-js"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"
import { NotFoundPage } from "../shell/route-states.tsx"
import { navIcon } from "../shell/nav.ts"
import { ComponentSlot, nameOf, useComponentState } from "./component-slot.tsx"

export const ComponentPage = (props: {
  readonly componentId: string
  /** Below `/x/<id>`, `/` at least. */
  readonly path: string
  readonly search: string
}) => {
  const current = useComponentState(() => props.componentId)
  const pages = () => {
    const { state } = current()
    return state.status === "off" ? [] : (state.component.contributes.pages ?? [])
  }
  const match = createMemo(() => matchPage(pages(), props.path))
  const name = () => nameOf(current().state, props.componentId)
  const [title, setTitle] = createSignal<string | null>(null)
  const pageTitle = () => {
    const found = match()
    return title() ?? (found === null ? name() : localized(found.page.title, i18n.locale))
  }
  usePageTitle(pageTitle)
  const home = () => componentHref(props.componentId, "/")
  const icon = () => {
    const { state } = current()
    return navIcon(
      state.status === "off"
        ? "puzzle"
        : (state.component.contributes.navigation?.[0]?.icon ?? "puzzle"),
    )
  }
  useTopBar({
    crumbs: () => (
      <Breadcrumbs
        label={t`Breadcrumb`}
        type={{ label: name(), href: home(), icon: icon() }}
        {...(props.path === "/" ? {} : { object: pageTitle() })}
      />
    ),
    phone: {
      get title() {
        return pageTitle()
      },
      get back() {
        return props.path === "/" ? undefined : { label: name(), href: home() }
      },
    },
  })
  const slotProps = createMemo((): PageProps | undefined => {
    const found = match()
    if (found === null) return undefined
    return {
      page: found.page.path,
      params: found.params,
      search: new URLSearchParams(props.search),
      setTitle: (next) => setTitle(next),
    }
  })
  // Listed and still not one of its pages: an address it does not have.
  const unknown = () => current().listed && current().state.status === "ready" && match() === null
  return (
    <Show when={!unknown()} fallback={<NotFoundPage />}>
      <div class={pageRecipe.frame}>
        <Show when={current().state.status === "ready" || current().state.status === "loading"}>
          <PageHeader title={pageTitle()} />
        </Show>
        <ComponentSlot
          componentId={props.componentId}
          size="lg"
          pick={(state) => {
            const found = match()
            return found === null ? undefined : state.web.pages?.[found.page.path]
          }}
          props={slotProps() as PageProps}
          offText={(component) => t`${component} was turned off`}
          class="mt-6"
        />
      </div>
    </Show>
  )
}
