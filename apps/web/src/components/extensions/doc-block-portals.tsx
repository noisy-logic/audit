/**
 * Doc blocks inside the editor render through portals of the shell (`DocBlockPortals`), so they
 * have the app's providers (query cache, router, language, theme) although ProseMirror owns the
 * element they sit in. The editor plugin mounts, updates and removes them here.
 */
import { useSyncExternalStore } from "react"
import { createPortal } from "react-dom"
import { ComponentDocBlock, type DocBlockProps } from "./doc-block.tsx"

let mounted: ReadonlyMap<HTMLElement, DocBlockProps> = new Map()
const listeners = new Set<() => void>()

const publish = (next: Map<HTMLElement, DocBlockProps>) => {
  mounted = next
  // Editor updates run inside React's commit at times: tell React afterwards.
  queueMicrotask(() => {
    for (const listener of listeners) listener()
  })
}

export const mountDocBlock = (element: HTMLElement, props: DocBlockProps): void => {
  const current = mounted.get(element)
  if (
    current !== undefined &&
    current.language === props.language &&
    current.source === props.source &&
    current.editable === props.editable
  ) {
    return
  }
  publish(new Map(mounted).set(element, props))
}

export const unmountDocBlock = (element: HTMLElement): void => {
  if (!mounted.has(element)) return
  const next = new Map(mounted)
  next.delete(element)
  publish(next)
}

export function DocBlockPortals() {
  const blocks = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => mounted,
  )
  return [...blocks].map(([element, props]) =>
    createPortal(<ComponentDocBlock {...props} />, element, props.portalKey),
  )
}
