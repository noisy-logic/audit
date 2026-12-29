import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { Equal } from "effect"
import { installFakeFetch } from "./api.ts"

type Globals = Record<string, PropertyDescriptor | undefined>

/** Bun's own descriptors of every global the DOM replaced or added (`undefined`: added). */
let bun: Globals | null = null
/** The DOM's descriptors of those globals, kept while a file without the DOM runs. */
let dom: Globals | null = null

const apply = (globals: Globals) => {
  for (const [key, descriptor] of Object.entries(globals)) {
    if (descriptor === undefined) Reflect.deleteProperty(globalThis, key)
    else Object.defineProperty(globalThis, key, descriptor)
  }
}

/**
 * Installs happy-dom's window as the global scope (`window`, `document`, but also its `Blob`,
 * `File`, `Response`, `URL`, `crypto`, `performance`…) and the stand-in `fetch` of `api.ts`.
 * After `leaveDom` it puts back the same window, so modules that kept a reference to it (React,
 * Testing Library, the query client's focus listeners) still see the live document.
 */
export const enterDom = () => {
  if (dom !== null) {
    apply(dom)
    dom = null
    return
  }
  if (bun !== null) return
  const before = Object.getOwnPropertyDescriptors(globalThis)
  GlobalRegistrator.register({ url: "http://localhost/" })
  // happy-dom's `Response`, `Headers`, `Request`… hold its window under a symbol key, which a
  // browser's never expose; the registrator copied that window onto the global scope, so it is a
  // second object. Effect hashes a failure structurally, through every key and getter: a failed
  // call carries its `Response`, so hashing it walked the whole window and every node and style
  // object its getters create, and once a few component files had run it never ended. Hashed by
  // reference, the page's objects are what a browser's are: things without a structure to walk.
  const symbol = Object.getOwnPropertySymbols(Response.prototype).find(
    (s) => s.description === "window",
  )
  for (const page of [globalThis, document, symbol && Reflect.get(Response.prototype, symbol)]) {
    if (typeof page === "object" && page !== null) Equal.byReferenceUnsafe(page)
  }
  // After registration, which replaces `fetch`.
  installFakeFetch()
  const after = Object.getOwnPropertyDescriptors(globalThis)
  bun = {}
  for (const key of Reflect.ownKeys(after)) {
    if (typeof key !== "string") continue
    const was = before[key]
    const now = after[key]
    if (was?.value === now?.value && was?.get === now?.get && was?.set === now?.set) continue
    bun[key] = was
  }
}

/** Puts Bun's own globals back (`fetch` included), for test files that run without a DOM. */
export const leaveDom = () => {
  if (bun === null || dom !== null) return
  dom = {}
  for (const key of Object.keys(bun)) dom[key] = Object.getOwnPropertyDescriptor(globalThis, key)
  apply(bun)
}

const cleanups: Array<() => void> = []

/** What a shared helper puts on the page is taken off again after every test, in every file. */
export const onPageCleanup = (clean: () => void) => void cleanups.push(clean)

/** Runs after each test of a file that uses the DOM (scripts/test-dom-scope.ts registers it). */
export const cleanPage = () => {
  for (const clean of cleanups) clean()
}
