import { createFileRoute } from "@tanstack/solid-router"

/** The thread opens beside its conversation, which draws it (`channel-screen.tsx`). */
export const Route = createFileRoute("/_app/_chat/c/$channelId/t/$threadId")({
  staticData: { screen: true, opens: ["message"] },
  component: () => null,
})
