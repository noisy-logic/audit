import { createFileRoute } from "@tanstack/react-router"
import { ComponentPage } from "../components/extensions/component-page.tsx"
import { componentCrumbs } from "../components/extensions/crumbs.ts"

/**
 * An installed component's pages, `/x/<id>/<path>`. The page lays itself out (`fullBleed`): the
 * padded column of the app's pages, or the whole area for a `layout: "full"` page.
 */
export const Route = createFileRoute("/_app/x/$componentId/$")({
  staticData: {
    fullBleed: true,
    crumb: ({ params }) => componentCrumbs(params.componentId ?? "", `/${params._splat ?? ""}`),
  },
  component: ComponentPageRoute,
})

function ComponentPageRoute() {
  const { componentId, _splat } = Route.useParams()
  return <ComponentPage componentId={componentId} rest={`/${_splat ?? ""}`} />
}
