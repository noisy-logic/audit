/**
 * Solid's `lazy` for the parts of a page whose code comes after it: the import goes here instead of
 * to `solid-js`, everywhere in the app.
 *
 * A part whose code could not be fetched fails its nearest error boundary, which for most parts is
 * the page's or the whole frame's: the network dropping while a menu's code was on its way took
 * everything off the screen. Such a part waits for the network instead, and loads once it is back.
 * Code that does not come while the server answers is gone (the server was updated): that fails.
 */
import { checkServer, isOnline, subscribeOnline } from "@audit/web-core/connection"
// oxlint-disable-next-line no-restricted-imports -- the one place it is wrapped
import { lazy as solidLazy, type Component } from "solid-js"

const online = () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  const stop = subscribeOnline(() => {
    if (!isOnline()) return
    stop()
    resolve()
  })
  return promise
}

/** Runs `load` until the server can be reached: once more after a failure, and after each wait. */
export const loadPart = async <T>(load: () => Promise<T>): Promise<T> => {
  let again = true
  while (true) {
    try {
      return await load()
    } catch (error) {
      await checkServer()
      if (isOnline()) {
        if (!again) throw error
        again = false
        continue
      }
      await online()
      again = true
    }
  }
}

/** For a whole page: that its code cannot be fetched is the route's to say, as for the routes' own. */
export const lazyPage = solidLazy

// oxlint-disable-next-line typescript/no-explicit-any -- as Solid's own: any component's props
export const lazy = <T extends Component<any>>(load: () => Promise<{ default: T }>) =>
  solidLazy(() => loadPart(load))
