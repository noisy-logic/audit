import { createSignal, onCleanup, type Accessor } from "solid-js"

/**
 * A ref whose element is handed on only once it is in the document, for code that measures it (a
 * virtual list watches its scroll area's size through the element's window). Solid builds elements
 * before it inserts them, and under a Suspense boundary they can stay out of the document for a
 * while: measured then, they have no window and no size, and the list would draw nothing for good.
 * A `ResizeObserver` reports the element as soon as it is attached and laid out.
 */
export const createAttachedRef = <T extends Element>(): readonly [
  attached: Accessor<T | undefined>,
  ref: (element: T) => void,
] => {
  const [attached, setAttached] = createSignal<T>()
  const ref = (element: T) => {
    const observer = new ResizeObserver(() => {
      if (!element.isConnected) return
      observer.disconnect()
      setAttached(() => element)
    })
    observer.observe(element)
    onCleanup(() => observer.disconnect())
  }
  return [attached, ref]
}
