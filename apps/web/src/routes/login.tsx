import { createFileRoute, redirect } from "@tanstack/solid-router"
import { strictSearch } from "../lib/search.ts"
import { validateSignInSearch, type SignInSearch } from "./sign-in.tsx"

// The sign-in page's earlier address, kept for bookmarks and links already sent.
export const Route = createFileRoute("/login")({
  validateSearch: strictSearch<SignInSearch>(validateSignInSearch),
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/sign-in", search, replace: true })
  },
})
