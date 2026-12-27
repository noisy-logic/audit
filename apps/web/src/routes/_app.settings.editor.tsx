import { createFileRoute } from "@tanstack/solid-router"
import { EditorPage } from "../settings/editor-privacy-pages.tsx"

export const Route = createFileRoute("/_app/settings/editor")({
  staticData: { screen: true },
  component: EditorPage,
})
