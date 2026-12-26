import { useCallback, useEffect, useState, useSyncExternalStore } from "react"

export type ShortcutHandlers = Readonly<Record<string, () => void>>

const isTypingTarget = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return true
  return target.closest('[role="dialog"], [role="listbox"], [role="menu"]') !== null
}

/** Single-key board shortcuts. Disabled while typing or inside dialogs/menus. */
export const useBoardShortcuts = (handlers: ShortcutHandlers) => {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (isTypingTarget(event.target)) return
      const handler = handlers[event.key]
      if (handler === undefined) return
      event.preventDefault()
      handler()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [handlers])
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)"

const subscribeReducedMotion = (onChange: () => void) => {
  const query = window.matchMedia(REDUCED_MOTION)
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}

export const useReducedMotion = () =>
  useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => false,
  )

const collapsedKey = (boardId: string) => `audit.board.${boardId}.collapsed`

const readCollapsed = (boardId: string): ReadonlySet<string> => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(collapsedKey(boardId)) ?? "[]")
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [])
  } catch {
    return new Set()
  }
}

/** The board's collapsed columns, remembered per board on this device. */
export const useCollapsedColumns = (
  boardId: string,
): readonly [ReadonlySet<string>, (columnId: string, collapsed: boolean) => void] => {
  const [state, setState] = useState(() => ({ boardId, ids: readCollapsed(boardId) }))
  const ids = state.boardId === boardId ? state.ids : readCollapsed(boardId)
  const set = useCallback(
    (columnId: string, collapsed: boolean) =>
      setState((current) => {
        const next = new Set(current.boardId === boardId ? current.ids : readCollapsed(boardId))
        if (collapsed) next.add(columnId)
        else next.delete(columnId)
        localStorage.setItem(collapsedKey(boardId), JSON.stringify([...next]))
        return { boardId, ids: next }
      }),
    [boardId],
  )
  return [ids, set]
}
