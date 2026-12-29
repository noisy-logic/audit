import { createFileRoute } from "@tanstack/solid-router"
import { SavedPage } from "../chat/chat-lists.tsx"

export const Route = createFileRoute("/_app/_chat/saved")({
  staticData: { screen: true },
  component: SavedPage,
})
