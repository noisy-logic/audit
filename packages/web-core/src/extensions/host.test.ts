import { createTestContext } from "@audit/component-sdk/testing/web"
import "../../test/dom.ts"
import { describe, expect, test } from "bun:test"
import type { ComponentWeb, Readable, WebContext } from "@audit/component-sdk/web"
import { lazy, writable } from "@audit/component-sdk/web"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { QueryClient } from "@tanstack/query-core"

// Loaded after dom.ts registers the Lingui macro mock.
const { createComponentHost } = await import("./host.ts")
const { createWebContext } = await import("./context.ts")
const { mountSlot } = await import("./slots.ts")
const { dispatchComponentRealtime } = await import("./realtime.ts")
const { isOnline, reportServerReachable } = await import("../connection.ts")
const { entryPath, navigationEntries } = await import("../navigation.ts")
const { featureCommands } = await import("../palette/commands.ts")
const { featureSlashCommands } = await import("./slash-commands.ts")

const component = (
  id: string,
  contributes: EnabledComponent["contributes"],
  availability: unknown = null,
): EnabledComponent => ({
  id: id as EnabledComponent["id"],
  version: "1.0.0",
  name: id[0]!.toUpperCase() + id.slice(1),
  contributes,
  permissionsPolicy: [],
  web: `/components/${id}/${"a".repeat(64)}/web.js`,
  style: null,
  availability,
})

const everyPlace: EnabledComponent["contributes"] = {
  navigation: [{ page: "/", label: "Fake", icon: "sparkles" }],
  pages: [{ path: "/", title: "Fake" }],
  commands: [{ id: "ask", title: "Ask" }],
  shortcuts: [{ command: "ask", keys: "g a" }],
  slashCommands: [{ id: "summary", title: "Summary" }],
  menus: [{ id: "explain", on: ["task"], title: "Explain" }],
}

/** A host whose modules come from `modules` by URL, as `import()` would give them. */
const hostWith = (modules: Readonly<Record<string, () => unknown>>) => {
  const removed: Array<string> = []
  const host = createComponentHost({
    publishRuntime: () => Promise.resolve(),
    importModule: async (url) => modules[url.split("?")[0]!]!(),
    addStyle: () => Promise.resolve(),
    removeStyle: (id) => removed.push(id),
    locale: () => "en",
    context: (enabled, availability) =>
      createWebContext(enabled, availability, {
        queryClient: new QueryClient(),
        locale: () => "en",
        timeZone: () => "UTC",
        user: () => ({ id: "u1", name: "Mia", role: "member" }),
        navigate: () => {},
        confirm: async () => true,
        pickItem: async () => null,
        overlay: async () => {},
        richText: createTestContext().context.richText,
      }),
    timeoutMs: 1000,
  })
  return { host, removed }
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

const fakePlaces = () => ({
  nav: navigationEntries.get().filter((entry) => entry.id.startsWith("component:")).length,
  commands: featureCommands.get().length,
  slash: featureSlashCommands.get().length,
})

/** A slot that draws a counter and follows its server's `ticks` topic. */
const counter =
  (log: Array<string>) => (element: HTMLElement, props: { n: number }, context: WebContext) => {
    const text = document.createElement("p")
    text.textContent = `n=${props.n}`
    element.append(text)
    const stop = context.onRealtime("ticks", () => log.push("tick"))
    return {
      update: (next: { n: number }) => {
        text.textContent = `n=${next.n}`
      },
      unmount: () => {
        stop()
        text.remove()
        log.push("unmounted")
      },
    }
  }

const tick = (componentId: string) =>
  dispatchComponentRealtime({
    _tag: "ComponentRealtime",
    componentId,
    topic: "ticks",
    data: null,
  } as Parameters<typeof dispatchComponentRealtime>[0])

describe("component host", () => {
  test("a slot mounts, updates in place and unmounts leaving nothing behind", async () => {
    const log: Array<string> = []
    const enabled = component("fake", { pages: [{ path: "/", title: "Fake" }] })
    const web: ComponentWeb = { pages: { "/": lazy(async () => counter(log) as never) } }
    const { host } = hostWith({ [enabled.web!]: () => ({ default: web }) })
    host.sync([enabled])
    await settled()
    const state = host.state("fake").get()
    expect(state.status).toBe("ready")
    if (state.status !== "ready") return
    const element = document.createElement("div")
    const statuses: Array<string> = []
    const slot = mountSlot<{ n: number }>(
      state.web.pages!["/"] as never,
      element,
      { n: 1 },
      state.context,
      (status) => statuses.push(status.status),
    )
    await settled()
    expect(element.textContent).toBe("n=1")
    expect(element.getAttribute("data-audit-component")).toBe("fake")
    slot.update({ n: 2 })
    expect(element.textContent).toBe("n=2")
    tick("fake")
    slot.unmount()
    tick("fake")
    expect(element.childNodes.length).toBe(0)
    expect(log).toEqual(["tick", "unmounted"])
    expect(statuses).toEqual(["loading", "mounted"])
    host.dispose()
  })

  test("a slot left before its code arrived mounts nothing", async () => {
    const log: Array<string> = []
    const context = { componentId: "fake" } as WebContext
    const element = document.createElement("div")
    const slot = mountSlot(
      lazy(async () => counter(log) as never),
      element,
      { n: 1 },
      context,
      () => {},
    )
    slot.unmount()
    await settled()
    expect(element.childNodes.length).toBe(0)
    expect(log).toEqual([])
  })

  test("turned off while open: its places go, its state says so and its stylesheet is removed", async () => {
    const enabled = component("fake", everyPlace)
    const web: ComponentWeb = {
      pages: { "/": () => ({ unmount: () => {} }) },
      commands: { ask: () => {} },
      slashCommands: { summary: () => "text" },
      menus: { explain: () => {} },
    }
    const { host, removed } = hostWith({ [enabled.web!]: () => ({ default: web }) })
    const before = fakePlaces()
    host.sync([enabled])
    await settled()
    expect(fakePlaces()).toEqual({
      nav: before.nav + 1,
      commands: before.commands + 1,
      slash: before.slash + 1,
    })
    host.sync([])
    expect(host.state("fake").get()).toEqual({ status: "off", name: "Fake" })
    expect(fakePlaces()).toEqual(before)
    expect(removed).toEqual(["fake"])
  })

  test("its entry goes where its manifest says: after an entry of a group, or at the group's end", async () => {
    const placed = component("placed", {
      pages: [
        { path: "/", title: "Placed" },
        { path: "/b", title: "Placed too" },
      ],
      navigation: [
        { page: "/", label: "After docs", icon: "calendar", group: "workspace", after: "docs" },
        // An anchor of another group does not pull it out of its own.
        {
          page: "/b",
          label: "Knowledge end",
          icon: "calendar",
          group: "knowledge",
          after: "inbox",
        },
      ],
    })
    const page = () => ({ unmount: () => {} })
    const { host } = hostWith({
      [placed.web!]: () => ({ default: { pages: { "/": page, "/b": page } } }),
    })
    host.sync([placed])
    await settled()
    const listed = navigationEntries.get()
    const workspace = listed.filter((entry) => entry.group === "workspace").map((e) => e.label())
    expect(workspace.slice(workspace.indexOf("Docs"), workspace.indexOf("Docs") + 2)).toEqual([
      "Docs",
      "After docs",
    ])
    expect(
      listed
        .filter((entry) => entry.group === "knowledge")
        .at(-1)
        ?.label(),
    ).toBe("Knowledge end")
    expect(listed.some((entry) => entry.group === "components")).toBe(false)
    host.dispose()
  })

  test("its project views are listed with the project's, before Settings, and go when it is off", async () => {
    const viewing = component("viewing", {
      projectViews: [{ id: "timeline", title: "Timeline", icon: "calendar" }],
    })
    const view = () => ({ unmount: () => {} })
    const { host } = hostWith({
      [viewing.web!]: () => ({ default: { projectViews: { timeline: view } } }),
    })
    host.sync([viewing])
    await settled()
    const project = () => navigationEntries.get().filter((entry) => entry.group === "project")
    expect(project().map((entry) => entry.label())).toEqual([
      "Board",
      "List",
      "Docs",
      "Timeline",
      "Settings",
    ])
    const timeline = project().find((entry) => entry.label() === "Timeline")
    expect(timeline?.icon).toBe("calendar")
    expect(entryPath(timeline!, "ops")).toBe("/p/ops/x/viewing/timeline")
    host.sync([])
    await settled()
    expect(project().some((entry) => entry.label() === "Timeline")).toBe(false)
    host.dispose()
  })

  test("a component that throws fails alone, readably, and loads again on retry", async () => {
    let broken = true
    const good = component("good", { pages: [{ path: "/", title: "Good" }] })
    const bad = component("bad", { pages: [{ path: "/", title: "Bad" }] })
    const page: ComponentWeb = { pages: { "/": () => ({ unmount: () => {} }) } }
    const { host } = hostWith({
      [good.web!]: () => ({ default: page }),
      [bad.web!]: () => {
        if (broken) throw new Error("The module exploded")
        return { default: page }
      },
    })
    host.sync([good, bad])
    await settled()
    expect(host.state("good").get().status).toBe("ready")
    expect(host.state("bad").get()).toMatchObject({
      status: "failed",
      error: "The module exploded",
    })
    broken = false
    host.retry("bad")
    await settled()
    expect(host.state("bad").get().status).toBe("ready")

    // A slot that throws on mount fails in its place only.
    const state = host.state("good").get()
    if (state.status !== "ready") throw new Error("not ready")
    const element = document.createElement("div")
    element.append(document.createElement("span"))
    let failure = ""
    mountSlot(
      () => {
        throw new Error("The page exploded")
      },
      element,
      {},
      state.context,
      (status) => {
        if (status.status === "failed") failure = status.error
      },
    )
    await settled()
    expect(failure).toBe("The page exploded")
    expect(element.childNodes.length).toBe(0)
    expect(host.state("good").get().status).toBe("ready")
    host.dispose()
  })

  test("offline before its code arrived: its entries stay, and it loads once the network is back", async () => {
    const enabled = component("far", {
      navigation: [{ page: "/", label: "Far", icon: "sparkles" }],
      pages: [{ path: "/", title: "Far" }],
    })
    const web: ComponentWeb = { pages: { "/": () => ({ unmount: () => {} }) } }
    const { host } = hostWith({
      [enabled.web!]: () => {
        if (!isOnline()) throw new TypeError("Failed to fetch dynamically imported module")
        return { default: web }
      },
    })
    const far = () => navigationEntries.get().filter((entry) => entry.label() === "Far").length
    // No memory of what this browser showed last: every entry is held a place.
    localStorage.clear()
    reportServerReachable(false)
    host.sync([enabled])
    await settled()
    expect(host.state("far").get().status).toBe("failed")
    expect(far()).toBe(1)

    reportServerReachable(true)
    await settled()
    expect(host.state("far").get().status).toBe("ready")
    expect(far()).toBe(1)
    host.dispose()
    expect(far()).toBe(0)
  })

  test("a module that implements a place its manifest does not declare is refused", async () => {
    const enabled = component("fake", { pages: [{ path: "/", title: "Fake" }] })
    const web: ComponentWeb = {
      pages: { "/": () => ({ unmount: () => {} }), "/secret": () => ({ unmount: () => {} }) },
    }
    const { host } = hostWith({ [enabled.web!]: () => ({ default: web }) })
    host.sync([enabled])
    await settled()
    expect(host.state("fake").get()).toMatchObject({ status: "failed" })
    host.dispose()
  })

  test("while `available` says no, none of its places exist; it changes live", async () => {
    // Like the assistant: available only when its server says there is a provider for the person.
    const enabled = component("assistant", everyPlace, { provider: false })
    const web: ComponentWeb = {
      available: (context): Readable<boolean> => {
        const on = writable(false)
        const follow = () =>
          on.set((context.availability.get() as { provider?: boolean } | null)?.provider === true)
        follow()
        context.availability.subscribe(follow)
        return on
      },
      pages: { "/": () => ({ unmount: () => {} }) },
      commands: { ask: () => {} },
      slashCommands: { summary: () => "text" },
      menus: { explain: () => {} },
    }
    const { host } = hostWith({ [enabled.web!]: () => ({ default: web }) })
    const before = fakePlaces()
    host.sync([enabled])
    await settled()
    expect(host.state("assistant").get()).toMatchObject({ status: "ready", available: false })
    expect(fakePlaces()).toEqual(before)

    host.sync([{ ...enabled, availability: { provider: true } }])
    expect(host.state("assistant").get()).toMatchObject({ status: "ready", available: true })
    expect(fakePlaces()).toEqual({
      nav: before.nav + 1,
      commands: before.commands + 1,
      slash: before.slash + 1,
    })

    host.sync([{ ...enabled, availability: { provider: false } }])
    expect(fakePlaces()).toEqual(before)
    host.dispose()
  })

  test("its panel and actions exist only while it is available; an open panel closes with them", async () => {
    const { featurePanels, openPanel } = await import("./panels.ts")
    const { actionsFor, featureActions } = await import("./text-actions.ts")
    const enabled = component(
      "helper",
      {
        panels: [{ id: "side", title: "Helper", icon: "sparkles" }],
        actions: [
          { id: "shout", title: "Shout", on: ["selection", "composer"] },
          { id: "look", title: "Look", on: ["task"] },
        ],
      },
      { on: true },
    )
    const shown = writable(true)
    const runs: Array<string> = []
    const web: ComponentWeb = {
      available: (context) => {
        const on = writable(true)
        const follow = () =>
          on.set((context.availability.get() as { on?: boolean } | null)?.on === true)
        context.availability.subscribe(follow)
        return on
      },
      panels: { side: () => ({ unmount: () => {} }) },
      actions: {
        shout: { run: (target) => void runs.push(`shout ${target.place}`), shown: () => shown },
        look: (target, context) => context.panels.open("side", { item: target.item?.id }),
      },
    }
    const { host } = hostWith({ [enabled.web!]: () => ({ default: web }) })
    host.sync([enabled])
    await settled()
    expect(featurePanels.get().map((panel) => panel.id)).toEqual(["helper:side"])
    expect(actionsFor(featureActions.get(), "composer").map((action) => action.label())).toEqual([
      "Shout",
    ])
    // An action runs on its target, and may open its own panel with what it asks.
    actionsFor(featureActions.get(), "composer")[0]!.run({
      place: "composer",
      item: null,
      project: null,
      field: null,
    })
    expect(runs).toEqual(["shout composer"])
    actionsFor(featureActions.get(), "task")[0]!.run({
      place: "task",
      item: { kind: "task", id: "t1", title: "One" },
      project: null,
      field: null,
    })
    expect(openPanel.get()).toMatchObject({ id: "helper:side", request: { data: { item: "t1" } } })
    // `shown` hides one action live, under `available`.
    shown.set(false)
    expect(actionsFor(featureActions.get(), "composer")).toEqual([])
    shown.set(true)

    host.sync([{ ...enabled, availability: { on: false } }])
    expect(featurePanels.get()).toEqual([])
    expect(featureActions.get()).toEqual([])
    expect(openPanel.get()).toBeNull()
    host.dispose()
  })

  test("`settings` keeps only the person's own settings; the workspace's stay while it is off for them", async () => {
    const enabled = component(
      "helper",
      { ...everyPlace, settings: { panels: ["workspace", "user"] } },
      { answer: false },
    )
    const web: ComponentWeb = {
      available: (context) => {
        const on = writable<boolean | "settings">(false)
        const follow = () => {
          const answer = (context.availability.get() as { answer?: boolean | "settings" } | null)
            ?.answer
          on.set(answer ?? false)
        }
        follow()
        context.availability.subscribe(follow)
        return on
      },
      settings: { workspace: () => ({ unmount: () => {} }), user: () => ({ unmount: () => {} }) },
      pages: { "/": () => ({ unmount: () => {} }) },
      commands: { ask: () => {} },
      slashCommands: { summary: () => "text" },
      menus: { explain: () => {} },
    }
    const settingsEntries = () =>
      navigationEntries
        .get()
        .filter((entry) => entry.id.startsWith("component:helper:settings"))
        .map((entry) => `${entry.group} ${entry.path}`)
    const { host } = hostWith({ [enabled.web!]: () => ({ default: web }) })
    const before = fakePlaces()
    host.sync([enabled])
    await settled()
    expect(settingsEntries()).toEqual(["admin-components /admin/x/helper"])
    expect(host.state("helper").get()).toMatchObject({ available: false, ownSettings: false })

    host.sync([{ ...enabled, availability: { answer: "settings" } }])
    expect(settingsEntries()).toEqual([
      "admin-components /admin/x/helper",
      "account-components /settings/x/helper",
    ])
    expect(host.state("helper").get()).toMatchObject({ available: false, ownSettings: true })
    expect(fakePlaces().commands).toBe(before.commands)

    host.sync([{ ...enabled, availability: { answer: true } }])
    expect(host.state("helper").get()).toMatchObject({ available: true, ownSettings: true })
    expect(fakePlaces().commands).toBe(before.commands + 1)
    host.dispose()
    expect(settingsEntries()).toEqual([])
  })
})
