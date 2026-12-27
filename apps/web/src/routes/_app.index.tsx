import { createFileRoute, redirect } from "@tanstack/solid-router"

// No home page yet: the workspace opens on its projects.
export const Route = createFileRoute("/_app/")({
  beforeLoad: () => {
    throw redirect({ to: "/projects", replace: true })
  },
})
