import { createFileRoute } from "@tanstack/solid-router"
import { ChatIndex } from "../chat/chat-index.tsx"

export const Route = createFileRoute("/_app/_chat/chat/")({
  staticData: { screen: true },
  component: ChatIndex,
})
