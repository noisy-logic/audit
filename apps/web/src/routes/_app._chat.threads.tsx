import { t as tMacro } from "@lingui/core/macro"
import { createFileRoute } from "@tanstack/react-router"
import { ThreadsView } from "../components/chat/saved-threads.tsx"

export const Route = createFileRoute("/_app/_chat/threads")({
  staticData: { crumb: () => [{ label: tMacro`Chat`, to: "/chat" }, { label: tMacro`Threads` }] },
  component: ThreadsView,
})
