import { describe, expect, test } from "bun:test"
import type { DocId } from "@audit/domain/ids"
import {
  EMPTY_TABS,
  MAX_TABS,
  activateIn,
  closeTabIn,
  moveTabIn,
  neighbourAfterClose,
  openTabIn,
  parseTabs,
  replaceTabIn,
  requestReplaceIn,
  setSplitIn,
  setReadingIn,
  setSourceIn,
  clearSourceIn,
  closeAndRememberIn,
  groupTabs,
  historyOf,
  navigateInTabIn,
  setDirectionIn,
  setPinnedIn,
  setTabGroupIn,
  stepTabIn,
  takeClosedIn,
} from "./tabs.ts"

const id = (n: number) => `doc-${n}` as DocId
const ids = (state: { readonly tabs: ReadonlyArray<{ readonly id: string }> }) =>
  state.tabs.map((tab) => tab.id)

describe("doc tab reducers", () => {
  test("open appends a new tab and re-opening only activates it", () => {
    let state = openTabIn(EMPTY_TABS, { id: id(1), projectSlug: null }, 1)
    state = openTabIn(state, { id: id(2), projectSlug: "OPS" }, 2)
    state = openTabIn(state, { id: id(1), projectSlug: null }, 3)
    expect(ids(state)).toEqual([id(1), id(2)])
    expect(state.tabs[0]?.lastActive).toBe(3)
    expect(state.tabs[1]?.projectSlug).toBe("OPS")
  })

  test("the 13th tab evicts the least recently active tab", () => {
    let state = EMPTY_TABS
    for (let n = 1; n <= MAX_TABS; n++) {
      state = openTabIn(state, { id: id(n), projectSlug: null }, n)
    }
    // Refresh tab 1 so tab 2 becomes the least recently active.
    state = activateIn(state, id(1), 100)
    state = openTabIn(state, { id: id(99), projectSlug: null }, 101)
    expect(state.tabs).toHaveLength(MAX_TABS)
    expect(ids(state)).not.toContain(id(2))
    expect(ids(state)).toContain(id(1))
    expect(ids(state).at(-1)).toBe(id(99))
  })

  test("close removes only the named tab", () => {
    const state = closeTabIn(
      openTabIn(
        openTabIn(EMPTY_TABS, { id: id(1), projectSlug: null }, 1),
        { id: id(2), projectSlug: null },
        2,
      ),
      id(1),
    )
    expect(ids(state)).toEqual([id(2)])
  })

  test("closing the active tab picks the right neighbour, else the left, else null", () => {
    const tabs = [
      { id: id(1), projectSlug: null, reading: false, lastActive: 1 },
      { id: id(2), projectSlug: null, reading: false, lastActive: 2 },
      { id: id(3), projectSlug: null, reading: false, lastActive: 3 },
    ]
    expect(neighbourAfterClose(tabs, id(2))).toBe(id(3))
    expect(neighbourAfterClose(tabs, id(3))).toBe(id(2))
    expect(neighbourAfterClose(tabs.slice(0, 1), id(1))).toBeNull()
  })

  test("move reorders and clamps the index", () => {
    let state = EMPTY_TABS
    for (let n = 1; n <= 3; n++) state = openTabIn(state, { id: id(n), projectSlug: null }, n)
    expect(ids(moveTabIn(state, id(3), 0))).toEqual([id(3), id(1), id(2)])
    expect(ids(moveTabIn(state, id(1), 99))).toEqual([id(2), id(3), id(1)])
    expect(moveTabIn(state, id(42), 0)).toBe(state)
  })

  test("reading is stored per tab", () => {
    const state = setReadingIn(
      openTabIn(EMPTY_TABS, { id: id(1), projectSlug: null }, 1),
      id(1),
      true,
    )
    expect(state.tabs[0]?.reading).toBe(true)
  })

  test("source mode is per tab, leaves reading mode, and turning the workspace switch off clears it", () => {
    const opened = openTabIn(
      openTabIn(EMPTY_TABS, { id: id(1), projectSlug: null }, 1),
      { id: id(2), projectSlug: null },
      2,
    )
    const state = setSourceIn(setReadingIn(opened, id(1), true), id(1), true)
    expect(state.tabs.map((tab) => [tab.source === true, tab.reading])).toEqual([
      [true, false],
      [false, false],
    ])
    const cleared = clearSourceIn(state)
    expect(cleared.tabs.some((tab) => tab.source === true)).toBe(false)
    // Nothing to clear: the same state, so no write and no re-render.
    expect(clearSourceIn(cleared)).toBe(cleared)
    expect(parseTabs(JSON.stringify(state)).tabs[0]?.source).toBe(true)
  })

  test("parseTabs drops malformed entries and tolerates bad JSON", () => {
    expect(parseTabs("not json")).toEqual(EMPTY_TABS)
    expect(parseTabs(null)).toEqual(EMPTY_TABS)
    const parsed = parseTabs(
      JSON.stringify({
        tabs: [
          { id: "a", projectSlug: null, reading: false, lastActive: 1 },
          { id: 7, projectSlug: null, reading: false, lastActive: 1 },
        ],
      }),
    )
    expect(ids(parsed)).toEqual(["a"])
  })

  test("replace opens the doc in the slot of the current tab", () => {
    let state = EMPTY_TABS
    for (let n = 1; n <= 3; n++) state = openTabIn(state, { id: id(n), projectSlug: null }, n)
    state = setReadingIn(state, id(2), true)
    const replaced = replaceTabIn(state, id(2), { id: id(9), projectSlug: "OPS" }, 10)
    expect(ids(replaced)).toEqual([id(1), id(9), id(3)])
    expect(replaced.tabs[1]).toEqual({
      id: id(9),
      projectSlug: "OPS",
      reading: false,
      lastActive: 10,
    })
  })

  test("replace activates a doc that is already open, and opens one without a current tab", () => {
    let state = EMPTY_TABS
    for (let n = 1; n <= 2; n++) state = openTabIn(state, { id: id(n), projectSlug: null }, n)
    const activated = replaceTabIn(state, id(1), { id: id(2), projectSlug: null }, 5)
    expect(ids(activated)).toEqual([id(1), id(2)])
    expect(activated.tabs[1]?.lastActive).toBe(5)
    expect(ids(replaceTabIn(state, null, { id: id(3), projectSlug: null }, 6))).toEqual([
      id(1),
      id(2),
      id(3),
    ])
  })

  test("the split remembers one open tab and ends when that tab closes", () => {
    let state = EMPTY_TABS
    for (let n = 1; n <= 3; n++) state = openTabIn(state, { id: id(n), projectSlug: null }, n)
    expect(setSplitIn(state, id(9))).toBe(state)
    state = setSplitIn(state, id(2))
    expect(state.split).toBe(id(2))
    expect(closeTabIn(state, id(3)).split).toBe(id(2))
    expect(closeTabIn(state, id(2)).split).toBeNull()
    expect(replaceTabIn(state, id(2), { id: id(7), projectSlug: null }, 9).split).toBeNull()
    expect(setSplitIn(state, null).split).toBeNull()
  })

  test("parseTabs restores the split only when its tab is still open", () => {
    const tabs = [{ id: "a", projectSlug: null, reading: false, lastActive: 1 }]
    expect(parseTabs(JSON.stringify({ tabs, split: "a" })).split).toBe("a" as DocId)
    expect(parseTabs(JSON.stringify({ tabs, split: "b" })).split).toBeNull()
    expect(parseTabs(JSON.stringify({ tabs })).split).toBeNull()
  })

  test("a requested replacement applies when the doc opens, whatever reopened the current tab before", () => {
    let state = EMPTY_TABS
    for (let n = 1; n <= 2; n++) state = openTabIn(state, { id: id(n), projectSlug: null }, n)
    state = requestReplaceIn(state, id(2), id(9))
    // The docs page re-opening the doc still on screen does not consume the replacement.
    state = openTabIn(state, { id: id(2), projectSlug: null }, 3)
    expect(ids(state)).toEqual([id(1), id(2)])
    state = openTabIn(state, { id: id(9), projectSlug: "OPS" }, 4)
    expect(ids(state)).toEqual([id(1), id(9)])
    expect(state.tabs[1]).toEqual({ id: id(9), projectSlug: "OPS", reading: false, lastActive: 4 })
    expect(state.pendingReplace).toBeNull()
    // Consumed once: opening the replaced doc again is a plain open.
    state = openTabIn(state, { id: id(2), projectSlug: null }, 5)
    expect(ids(state)).toEqual([id(1), id(9), id(2)])
  })

  test("a requested replacement without a current tab opens the doc as a new tab", () => {
    const state = requestReplaceIn(EMPTY_TABS, null, id(9))
    expect(ids(openTabIn(state, { id: id(9), projectSlug: null }, 1))).toEqual([id(9)])
  })
})

describe("tab history, pinning and groups", () => {
  const open = (...ns: number[]) =>
    ns.reduce((state, n) => openTabIn(state, { id: id(n), projectSlug: null }, n), EMPTY_TABS)

  test("following a link replaces the tab and remembers where it was; Back and Forward walk it", () => {
    let state = navigateInTabIn(open(1, 2), id(2), { id: id(5), projectSlug: null }, 10)
    expect(ids(state)).toEqual([id(1), id(5)])
    expect(historyOf(state, id(5))).toEqual({ back: [id(2)], forward: [] })
    state = navigateInTabIn(state, id(5), { id: id(6), projectSlug: null }, 11)
    const back = stepTabIn(state, id(6), -1, 12)
    expect(back.to).toBe(id(5))
    expect(ids(back.state)).toEqual([id(1), id(5)])
    expect(historyOf(back.state, id(5))).toEqual({ back: [id(2)], forward: [id(6)] })
    const forward = stepTabIn(back.state, id(5), 1, 13)
    expect(forward.to).toBe(id(6))
    expect(historyOf(forward.state, id(6))).toEqual({ back: [id(2), id(5)], forward: [] })
    // Nothing further that way.
    expect(stepTabIn(forward.state, id(6), 1, 14).to).toBeNull()
  })

  test("a new link clears Forward, and a doc already open is activated instead", () => {
    let state = navigateInTabIn(open(1), id(1), { id: id(2), projectSlug: null }, 5)
    state = stepTabIn(state, id(2), -1, 6).state
    state = navigateInTabIn(state, id(1), { id: id(3), projectSlug: null }, 7)
    expect(historyOf(state, id(3))).toEqual({ back: [id(1)], forward: [] })
    const reopened = navigateInTabIn(open(1, 2), id(1), { id: id(2), projectSlug: null }, 9)
    expect(ids(reopened)).toEqual([id(1), id(2)])
    expect(reopened.tabs[1]?.lastActive).toBe(9)
  })

  test("a pinned tab stays: links followed in it open a new tab beside it", () => {
    let state = setPinnedIn(open(1, 2), id(1), true)
    state = navigateInTabIn(state, id(1), { id: id(7), projectSlug: null }, 10)
    expect(ids(state)).toEqual([id(1), id(7), id(2)])
    expect(state.pinned).toEqual([id(1)])
    expect(setPinnedIn(state, id(1), false).pinned).toEqual([])
  })

  test("closed tabs come back newest first, once", () => {
    let state = closeAndRememberIn(open(1, 2, 3), id(2))
    state = closeAndRememberIn(state, id(3))
    const first = takeClosedIn(state)
    expect(first.tab?.id).toBe(id(3))
    const second = takeClosedIn(first.state)
    expect(second.tab?.id).toBe(id(2))
    expect(takeClosedIn(second.state).tab).toBeNull()
  })

  test("the second group holds its own tabs; moving its shown tab back shows its neighbour", () => {
    let state = setSplitIn(open(1, 2, 3), id(2))
    state = setSplitIn(state, id(3))
    expect(groupTabs(state, "side").map((tab) => tab.id)).toEqual([id(2), id(3)])
    expect(groupTabs(state, "main").map((tab) => tab.id)).toEqual([id(1)])
    state = setTabGroupIn(state, id(3), "main")
    expect(state.split).toBe(id(2))
    state = setTabGroupIn(state, id(2), "main")
    expect(state.split).toBeNull()
    expect(groupTabs(state, "side")).toEqual([])
  })

  test("history, pins, groups and closed tabs survive a reload; bad entries are dropped", () => {
    let state = navigateInTabIn(open(1, 2), id(2), { id: id(5), projectSlug: null }, 10)
    state = setSplitIn(setPinnedIn(state, id(1), true), id(5))
    state = setDirectionIn(closeAndRememberIn(open(1, 9), id(9)), "down")
    const stored = {
      ...JSON.parse(JSON.stringify(state)),
      history: { [id(1)]: { back: [id(3), 7], forward: "x" } },
      pinned: [id(1), id(42)],
    }
    const parsed = parseTabs(JSON.stringify(stored))
    expect(parsed.direction).toBe("down")
    expect(parsed.pinned).toEqual([id(1)])
    expect(historyOf(parsed, id(1))).toEqual({ back: [id(3)], forward: [] })
    expect(parsed.closed?.map((tab) => tab.id)).toEqual([id(9)])
  })
})
