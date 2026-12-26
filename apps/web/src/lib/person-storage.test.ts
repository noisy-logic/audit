import "../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { act, renderHook } from "@testing-library/react"
import type { DocId } from "@audit/domain/ids"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { forgetPersonContent, setStoragePerson, unsentWorkOf } from "@audit/web-core/person-storage"
// Loaded after dom.ts installs the DOM whose storage the stores use; static imports run too early.
const { readDraft, writeDraft } = await import("@audit/web-core/chat/drafts")
const { readLastChannel, writeLastChannel } = await import("@audit/web-core/chat/model")
const { docTabsNow, openTab, setUnsavedSource, unsavedSourceOf } =
  await import("../components/docs/doc-tabs.ts")
const { rememberWorkspacePath, setProjectPinned, usePinnedProjects, workspaceBackPath } =
  await import("../components/shell/sidebar-storage.ts")
const { askAssistant, consumePrompt, useAssistantState } =
  await import("../components/ai/ai-store.ts")

const ANA = "user-ana"
const BRUNO = "user-bruno"
const DOC = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b" as DocId

const text = (value: string): RichDoc =>
  ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
  }) as RichDoc

/** Everything in local storage, as the next person on the browser could read it. */
const everything = () =>
  Object.keys(localStorage)
    .map((key) => `${key}=${localStorage.getItem(key)}`)
    .join("\n")

afterEach(() => {
  setStoragePerson(null)
  localStorage.clear()
  sessionStorage.clear()
  consumePrompt()
})

describe("two people on one browser", () => {
  test("a chat draft is kept for its writer only and goes when they sign out", () => {
    setStoragePerson(ANA)
    writeDraft("channel:c1", text("Ana's secret plan"))
    writeDraft("thread:m1", text("Ana's reply"))
    expect(unsentWorkOf(ANA)).toEqual({ drafts: 2, docs: 0 })

    // Ana signs out after being warned.
    forgetPersonContent(ANA)
    setStoragePerson(null)
    expect(everything()).not.toContain("Ana's")

    setStoragePerson(BRUNO)
    expect(readDraft("channel:c1")).toBeUndefined()
    expect(readDraft("thread:m1")).toBeUndefined()
  })

  test("someone signing in after a session ended without sign-out does not get the drafts", () => {
    setStoragePerson(ANA)
    writeDraft("channel:c1", text("Ana's draft"))
    setStoragePerson(BRUNO)
    expect(readDraft("channel:c1")).toBeUndefined()
    expect(unsentWorkOf(BRUNO)).toEqual({ drafts: 0, docs: 0 })
    writeDraft("channel:c1", text("Bruno's draft"))
    setStoragePerson(ANA)
    expect(readDraft("channel:c1")).toEqual(text("Ana's draft"))
  })

  test("unsaved doc edits count as unsent work, belong to their writer and go at sign-out", () => {
    setStoragePerson(ANA)
    setUnsavedSource(DOC, { base: "Alpha\n", text: "Alpha, Ana's edit\n" })
    expect(unsentWorkOf(ANA)).toEqual({ drafts: 0, docs: 1 })

    setStoragePerson(BRUNO)
    expect(unsavedSourceOf(DOC)).toBeNull()

    forgetPersonContent(ANA)
    expect(everything()).not.toContain("Ana's edit")
  })

  test("after sign-out the browser no longer opens the app offline as that person", () => {
    localStorage.setItem("audit.me", JSON.stringify({ displayName: "Ana's name" }))
    forgetPersonContent(ANA)
    expect(everything()).not.toContain("Ana's")
  })

  test("tabs, pins, the last channel and Back stay with their owner across sign-out", () => {
    setStoragePerson(ANA)
    openTab({ id: DOC, projectKey: null })
    setProjectPinned("project-ana", true)
    writeLastChannel("channel-ana")
    rememberWorkspacePath("/p/ANA/board")
    forgetPersonContent(ANA)

    const pins = renderHook(() => usePinnedProjects())
    act(() => setStoragePerson(BRUNO))
    expect(docTabsNow().tabs).toEqual([])
    expect(pins.result.current).toEqual([])
    expect(readLastChannel()).toBeNull()
    expect(workspaceBackPath()).toBe("/")

    act(() => setStoragePerson(ANA))
    expect(docTabsNow().tabs.map((tab) => tab.id)).toEqual([DOC])
    expect(pins.result.current).toEqual(["project-ana"])
    expect(readLastChannel()).toBe("channel-ana")
    expect(workspaceBackPath()).toBe("/p/ANA/board")
    pins.unmount()
  })

  test("a question queued for the assistant is dropped when someone else signs in", () => {
    setStoragePerson(ANA)
    const assistant = renderHook(() => useAssistantState())
    act(() => askAssistant("Summarise Ana's notes"))
    expect(assistant.result.current.prompt?.text).toBe("Summarise Ana's notes")
    act(() => setStoragePerson(BRUNO))
    expect(assistant.result.current.prompt).toBeNull()
    assistant.unmount()
  })

  test("values stored before they were per person go to the first person who signs in", () => {
    localStorage.setItem("audit.chatDraft:channel:c1", JSON.stringify(text("old draft")))
    localStorage.setItem("audit.lastChannel", "channel-old")
    setStoragePerson(ANA)
    expect(readDraft("channel:c1")).toEqual(text("old draft"))
    expect(readLastChannel()).toBe("channel-old")
    expect(localStorage.getItem("audit.chatDraft:channel:c1")).toBeNull()
    expect(localStorage.getItem("audit.lastChannel")).toBeNull()
  })
})
