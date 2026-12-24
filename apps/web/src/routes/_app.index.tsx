import { createFileRoute } from "@tanstack/react-router"
import { HomePage } from "../components/home/home-page.tsx"

export const Route = createFileRoute("/_app/")({
  component: Home,
})

function Home() {
  const { me } = Route.useRouteContext()
  return <HomePage me={me} />
}
