import { createFileRoute } from "@tanstack/solid-router"
import { JoinPage } from "../sign-in.tsx"

export const Route = createFileRoute("/join/$token")({
  component: () => {
    const params = Route.useParams()
    return <JoinPage token={params().token} />
  },
})
