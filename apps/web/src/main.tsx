import "./styles.css"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { RouterProvider } from "@tanstack/react-router"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { AppProviders } from "./components/providers.tsx"
import { activateInitialLocale } from "./i18n.ts"
import { offerReloadOnStaleChunks } from "./lib/app-update.ts"
import { followWorkerNavigation } from "./lib/worker-navigation.ts"
import { createAppRouter } from "./router.tsx"

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false } },
})
const router = createAppRouter(queryClient)

offerReloadOnStaleChunks(window)

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  followWorkerNavigation(navigator.serviceWorker, (path) => router.history.push(path))
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js")
  })
}

const root = document.getElementById("root")
if (root === null) throw new Error("Missing #root element")

const mount = (element: HTMLElement) =>
  createRoot(element).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AppProviders>
          <RouterProvider router={router} />
        </AppProviders>
      </QueryClientProvider>
    </StrictMode>,
  )

// The first paint is in the reader's language: their catalog loads before the app mounts. Without
// any catalog there is no translated text to show, so this one message is in English.
void activateInitialLocale().then(
  () => mount(root),
  () => {
    root.textContent = "The app could not load. Check your connection and reload the page."
  },
)
