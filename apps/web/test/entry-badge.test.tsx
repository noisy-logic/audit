/**
 * The count beside a sidebar entry follows what keeps it: an installed component's badge changes
 * after the sidebar drew it (a realtime push), and the row shows the new count.
 */
import "../../../packages/web-core/test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import type { NavEntry } from "@audit/web-core/navigation"
import { createStore } from "@audit/web-core/store"
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query"
import { cleanup, render } from "../../../packages/kit/test/dom.ts"
import { EntryBadge } from "../src/shell/entry-badge.tsx"

// This file may not be the first to load the kit's test page, which empties it after each test.
afterEach(cleanup)

test("a component's badge shows each new count after the row drew", () => {
  const count = createStore(0)
  let listeners = 0
  const entry: NavEntry = {
    id: "component:probe:/",
    group: "components",
    label: () => "Probe",
    icon: "flask-conical",
    path: "/x/probe",
    places: ["sidebar"],
    liveBadge: {
      count: count.get,
      subscribe: (listener) => {
        listeners += 1
        const stop = count.subscribe(listener)
        return () => {
          listeners -= 1
          stop()
        }
      },
      label: (n) => `${n} new`,
    },
  }
  const { container } = render(() => (
    <QueryClientProvider client={new QueryClient()}>
      <EntryBadge entry={entry}>{(n) => <p>{n() > 0 ? `Probe ${n()}` : "Probe"}</p>}</EntryBadge>
    </QueryClientProvider>
  ))
  expect(container.textContent).toBe("Probe")
  count.set(1)
  expect(container.textContent).toBe("Probe 1")
  count.set(3)
  expect(container.textContent).toBe("Probe 3")
  // One subscription for the row, not one per count.
  expect(listeners).toBe(1)
})
