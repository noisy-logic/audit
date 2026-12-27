import { loadChat } from "@audit/web-core/route-data"
import { createFileRoute, Outlet } from "@tanstack/solid-router"
import { ChatLayout } from "../chat/chat-layout.tsx"

export const Route = createFileRoute("/_app/_chat")({
  loader: ({ context }) => loadChat(context.queryClient),
  component: () => (
    <ChatLayout>
      <Outlet />
    </ChatLayout>
  ),
})
