import { createFileRoute, useLocation } from "@tanstack/solid-router"
import { ComponentPage } from "../components/component-page.tsx"

/** An installed component's page: `/x/<id>/<path>`, drawn by the component. */
export const Route = createFileRoute("/_app/x/$component/$")({
  staticData: { screen: true },
  component: () => {
    const params = Route.useParams()
    const location = useLocation()
    return (
      <ComponentPage
        componentId={params().component}
        path={`/${params()._splat ?? ""}`}
        search={location().searchStr}
      />
    )
  },
})
