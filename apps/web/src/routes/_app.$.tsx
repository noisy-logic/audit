import { createFileRoute } from "@tanstack/solid-router"
import { NotFoundPage } from "../shell/route-states.tsx"

/** An address the app has no page for, inside the signed-in frame. */
export const Route = createFileRoute("/_app/$")({
  component: NotFoundPage,
})
