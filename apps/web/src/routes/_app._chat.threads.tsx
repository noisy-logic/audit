import { createFileRoute } from "@tanstack/solid-router"
import { ThreadsPage } from "../chat/chat-lists.tsx"

export const Route = createFileRoute("/_app/_chat/threads")({
  staticData: { screen: true },
  component: ThreadsPage,
})
