/**
 * A component built as the builder builds it, loaded with the app's shared modules
 * (`src/components/shared-modules.ts`), mounted as the app mounts a slot: what keeps state in the
 * app is the same for it. Its toast shows in the app's toaster; its dialog and the app's stack, so
 * Escape closes only the top one and focus goes back where it was; its writes are covered by
 * "Leave site?"; and the kit's dialog inside it reads the words the app provides.
 */
import { dependencies } from "../package.json"
import { richTextHost } from "../src/components/rich-text-host.tsx"
import "../../../packages/web-core/test/dom.ts"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { RUNTIME_KEY, type ComponentRuntime } from "@audit/component-sdk/shared"
import type { Slot, WebContext } from "@audit/component-sdk/web"
import { Button } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { KitProvider } from "@audit/kit/strings"
import { toast as showToast, Toaster } from "@audit/kit/toast"
import { createWebContext } from "@audit/web-core/extensions/context"
import { mountSlot } from "@audit/web-core/extensions/slots"
import { setToaster } from "@audit/web-core/toast"
import { createStore } from "@audit/web-core/store"
import { QueryClient } from "@tanstack/query-core"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createSignal, getOwner, onCleanup, onMount } from "solid-js"
import { expectFocus, render, settle } from "../../../packages/kit/test/dom.ts"
import { createSlotOwner } from "../src/components/component-slot.tsx"
import { sharedModules } from "../src/components/shared-modules.ts"

/** The component: a toast, a dialog of its own with a field, and a write of 70 KB. */
const SOURCE = `
import { solid, useComponent } from "@audit/component-sdk/web/solid"
import { Button } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import { toast } from "@audit/web-core/toast"
import { createSignal } from "solid-js"

const Page = () => {
  const context = useComponent()
  const [open, setOpen] = createSignal(false)
  return (
    <>
      <Button onClick={() => toast({ title: "Saved by the component" })}>Toast</Button>
      <Button onClick={() => setOpen(true)}>Its dialog</Button>
      <Button onClick={() => void context.api.json("POST", "/notes", { text: "x".repeat(70000) })}>
        Save
      </Button>
      <Dialog open={open()} onOpenChange={setOpen} title="Component dialog">
        <Field label="Note">
          <Input />
        </Field>
      </Dialog>
    </>
  )
}

export default solid(Page)
`

let dir: string
let slot: Slot<object>

beforeAll(async () => {
  const loaders: Readonly<Record<string, () => Promise<object>>> = sharedModules
  const runtime: ComponentRuntime = {
    load: (spec) => loaders[spec]?.() as Promise<Readonly<Record<string, unknown>>> | undefined,
    versions: {
      "solid-js": dependencies["solid-js"],
      "@tanstack/query-core": dependencies["@tanstack/query-core"],
    },
  }
  Object.defineProperty(globalThis, RUNTIME_KEY, { value: runtime, configurable: true })
  dir = await mkdtemp(join(tmpdir(), "audit-component-sharing-"))
  await writeFile(join(dir, "web.tsx"), SOURCE)
  const child = Bun.spawn([
    process.execPath,
    join(import.meta.dir, "../../../packages/component-sdk/test/web/bundle-entry.ts"),
    join(dir, "web.tsx"),
    join(dir, "web.js"),
  ])
  expect(await child.exited).toBe(0)
  // Built at run time: its path is known only now.
  slot = ((await import(join(dir, "web.js"))) as { default: Slot<object> }).default
}, 60_000)

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
  Reflect.deleteProperty(globalThis, RUNTIME_KEY)
})

const realFetch = globalThis.fetch

/** Requests the component sent, each answered when the test says so. */
let requests: Array<{ init: RequestInit | undefined; answer: () => void }> = []

beforeEach(() => {
  requests = []
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    const { promise, resolve } = Promise.withResolvers<Response>()
    requests.push({ init, answer: () => resolve(Response.json({ ok: true })) })
    return promise
  }) as typeof fetch
  // As `app.tsx` does: web-core's notices show as the kit's toasts.
  setToaster((notice) => void showToast({ title: notice.title }))
})

afterEach(() => {
  globalThis.fetch = realFetch
})

// This file may not be the first to load the kit's test page, which empties it after each test.

const context = (): WebContext =>
  createWebContext({ id: "notes" }, createStore<unknown>(null), {
    queryClient: new QueryClient(),
    locale: () => "en",
    timeZone: () => "UTC",
    user: () => ({ id: "u1", name: "Olivia", role: "owner" }),
    navigate: () => {},
    confirm: () => Promise.resolve(true),
    pickItem: () => Promise.resolve(null),
    overlay: () => Promise.resolve(),
    richText: richTextHost(() => null),
  })

/** The component's page, mounted as a place of the app mounts it: under the place's owner. */
const Place = () => {
  const wrap = createSlotOwner(getOwner())
  const element = document.createElement("div")
  onMount(() => {
    const handle = mountSlot(slot, element, {}, context(), () => {}, wrap)
    onCleanup(handle.unmount)
  })
  return element
}

/** Waits for the slot: its module's shims load the app's kit first. */
const mounted = async () => {
  const find = () =>
    [...document.querySelectorAll("button")].find((button) => button.textContent === "Toast")
  for (let tries = 0; tries < 50 && find() === undefined; tries++) await settle()
  const button = find()
  if (button === undefined) throw new Error("The component did not mount")
  return button
}

describe("a component inside the app", () => {
  test("its toast shows in the app's toaster", async () => {
    const { screen, user } = render(() => (
      <>
        <Place />
        <Toaster label="Notifications" />
      </>
    ))
    await user.click(await mounted())
    await settle()
    const region = screen.getByRole("region", { name: "Notifications (F8)" })
    expect(region.textContent).toContain("Saved by the component")
  })

  test("its dialog over the app's: Escape closes only its own, then the app's, and focus comes back each time", async () => {
    const [open, setOpen] = createSignal(false)
    const { screen, user } = render(() => (
      <KitProvider strings={{ close: "Fechar" }}>
        <Button onClick={() => setOpen(true)}>Settings</Button>
        <Dialog open={open()} onOpenChange={setOpen} title="App dialog">
          <Place />
        </Dialog>
      </KitProvider>
    ))
    const opener = screen.getByRole("button", { name: "Settings" })
    await user.click(opener)
    await settle()
    await mounted()
    const own = screen.getByRole("button", { name: "Its dialog" })
    await user.click(own)
    await settle()
    const top = screen.getByRole("dialog", { name: "Component dialog" })
    // The kit inside the component reads the words the app provides.
    expect(top.querySelector("button[aria-label='Fechar']")).not.toBeNull()
    expectFocus(screen.getByRole("textbox", { name: "Note" }))
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("dialog", { name: "Component dialog" })).toBeNull()
    expect(screen.getByRole("dialog", { name: "App dialog" })).toBeTruthy()
    expectFocus(screen.getByRole("button", { name: "Its dialog" }))
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("dialog")).toBeNull()
    expectFocus(opener)
  })

  test("the app's dialog over its own: Escape closes only the app's, and focus goes back into its own", async () => {
    const [open, setOpen] = createSignal(false)
    const { screen, user } = render(() => (
      <>
        <Place />
        <Dialog open={open()} onOpenChange={setOpen} title="Confirm it is you">
          <Button>Continue</Button>
        </Dialog>
      </>
    ))
    await mounted()
    const own = screen.getByRole("button", { name: "Its dialog" })
    await user.click(own)
    await settle()
    const note = screen.getByRole("textbox", { name: "Note" })
    expectFocus(note)
    // The app asks over it, as the reauthentication dialog does.
    setOpen(true)
    await settle()
    expect(screen.getByRole("dialog", { name: "Confirm it is you" })).toBeTruthy()
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("dialog", { name: "Confirm it is you" })).toBeNull()
    expect(screen.getByRole("dialog", { name: "Component dialog" })).toBeTruthy()
    expectFocus(note)
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("dialog")).toBeNull()
    expectFocus(own)
  })

  test('its write keeps "Leave site?" up until it is done', async () => {
    const { screen, user } = render(() => <Place />)
    await mounted()
    const leaving = () => {
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(leaving()).toBe(false)
    await user.click(screen.getByRole("button", { name: "Save" }))
    expect(requests).toHaveLength(1)
    // Too large to outlive the page as `keepalive`: the browser asks before leaving.
    expect(requests[0]?.init?.keepalive).toBeUndefined()
    expect(leaving()).toBe(true)
    requests[0]?.answer()
    await settle()
    expect(leaving()).toBe(false)
  })
})
