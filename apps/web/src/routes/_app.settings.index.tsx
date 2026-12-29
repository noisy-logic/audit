import { createFileRoute, redirect } from "@tanstack/solid-router"

/** `/settings` opens the first of them, the profile. */
export const Route = createFileRoute("/_app/settings/")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/profile", replace: true })
  },
})
