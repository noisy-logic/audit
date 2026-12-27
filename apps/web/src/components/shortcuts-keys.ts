import { useNavigate } from "@tanstack/react-router"
import { useEffect } from "react"
import { registerNavigationShortcuts } from "@audit/web-core/shortcuts/navigation"

/** The `/` and `g` shortcuts (`registerNavigationShortcuts`), navigating with the router. */
export function useNavigationShortcuts(): void {
  const navigate = useNavigate()
  useEffect(() => registerNavigationShortcuts((path) => void navigate({ to: path })), [navigate])
}
