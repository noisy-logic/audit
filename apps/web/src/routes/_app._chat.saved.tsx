import { t as tMacro } from "@lingui/core/macro"
import { createFileRoute } from "@tanstack/react-router"
import { SavedView } from "../components/chat/saved-threads.tsx"

export const Route = createFileRoute("/_app/_chat/saved")({
  staticData: { crumb: () => [{ label: tMacro`Chat`, to: "/chat" }, { label: tMacro`Saved` }] },
  component: SavedView,
})
