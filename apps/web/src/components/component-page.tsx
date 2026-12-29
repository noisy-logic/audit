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
  // A full page draws its own header; until it is there (loading, failed, off) the app's frame says
  // what is going on.
  const full = () => match()?.page.layout === "full" && current().state.status === "ready"
  const slot = (cls: string) => (
    <ComponentSlot
      componentId={props.componentId}
      size="lg"
      pick={(state) => {
        const found = match()
        return found === null ? undefined : state.web.pages?.[found.page.path]
      }}
      props={slotProps() as PageProps}
      offText={(component) => t`${component} was turned off`}
      class={cls}
    />
  )
  return (
    <Show when={!unknown()} fallback={<NotFoundPage />}>
      <Show
        when={full()}
        fallback={
          <div class={pageRecipe.frame}>
            <Show when={current().state.status === "ready" || current().state.status === "loading"}>
              <PageHeader title={pageTitle()} />
            </Show>
            {slot("mt-6")}
          </div>
        }
      >
        {/* A short window: the page grows and `main` scrolls, as a board does. */}
        <div class="flex min-h-0 flex-1 flex-col short:flex-none">
          {slot("flex min-h-0 flex-1 flex-col")}
        </div>
      </Show>
    </Show>
  )
}
