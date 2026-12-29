/**
 * The probe's web module, for the host's tests: plain DOM, no framework, so it shows a slot needs
 * nothing of the app's. A page (with a part loaded on demand, so the package holds a chunk beside
 * `web.js`), its settings panels, a doc block, a slash command, a section on home, a view of every
 * project, a badge kept by realtime, a mark on every task card, a panel of the whole app (opened
 * by its command, its shortcut and its actions on items) and actions that give text back to the
 * field they were offered on. `/away` on its server turns all of it off for the person, live.
 */
import {
  defineWeb,
  lazy,
  type DocBlockProps,
  type PageProps,
  type PanelProps,
  type ProjectViewProps,
  type Slot,
  type TaskMark,
  type WebContext,
  writable,
} from "@audit/component-sdk/web"

interface Note {
  readonly id: number
  readonly body: string
}

const notes = (context: WebContext) => context.api.json<ReadonlyArray<Note>>("GET", "/notes")

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  properties: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: ReadonlyArray<Node | string>
): HTMLElementTagNameMap[K] => {
  const node = Object.assign(document.createElement(tag), properties)
  node.append(...children)
  return node
}

const home: Slot<PageProps> = (root, props, context) => {
  // Breaks on purpose, for the host's failure panel.
  if (props.search.get("explode") === "1") throw new Error("The probe exploded on purpose")
  const list = element("ul", { className: "x:list-disc x:ps-5" })
  list.setAttribute("aria-label", "Notes")
  const refresh = async () => {
    const items = (await notes(context)).map((note) => {
      const link = element("a", { href: context.href(`/notes/${note.id}?from=list`) }, note.body)
      link.addEventListener("click", (event) => {
        event.preventDefault()
        context.navigate(`/notes/${note.id}?from=list`)
      })
      return element("li", {}, link)
    })
    list.replaceChildren(...items)
  }
  const input = element("input", { className: "x:rounded-md x:border x:px-2" })
  const add = element("button", { type: "button" }, "Add note")
  add.addEventListener("click", async () => {
    await context.api.json("POST", "/notes", { text: input.value })
    input.value = ""
    await refresh()
    context.toast({ title: "Note added", tone: "success" })
  })
  const notify = element("button", { type: "button" }, "Notify me")
  notify.addEventListener("click", async () => {
    await context.api.fetch("/notify", { method: "POST" })
    context.toast({ title: "Notification sent", tone: "success" })
  })
  const box = element(
    "div",
    { className: "x:flex x:flex-col x:gap-3 x:p-4 probe" },
    element("p", {}, `Locale ${context.locale}, time zone ${context.timeZone}`),
    element("label", { className: "x:flex x:items-center x:gap-2" }, "New note", input),
    add,
    notify,
    list,
  )
  box.dataset.testid = "probe-styled"
  root.append(box)
  const stop = context.onRealtime("notes", () => void refresh())
  void refresh()
  return {
    unmount: () => {
      stop()
      box.remove()
    },
  }
}

const panel =
  (text: (context: WebContext) => string): Slot<unknown> =>
  (root, _props, context) => {
    const paragraph = element("p", {}, text(context))
    root.append(paragraph)
    return { unmount: () => paragraph.remove() }
  }

const block: Slot<DocBlockProps> = (root, props) => {
  let current = props
  const label = element("span")
  const shout = element("button", { type: "button" }, "Shout")
  shout.addEventListener("click", () => current.onChange(`${current.source.trim()}!`))
  const box = element("div", { className: "x:flex x:items-center x:gap-2" }, label, shout)
  box.dataset.testid = "probe-block"
  const show = (next: DocBlockProps) => {
    current = next
    label.textContent = `Probe block: ${next.source.trim()}`
    shout.hidden = !next.editable
  }
  show(props)
  root.append(box)
  return { update: show, unmount: () => box.remove() }
}

/** Says what is open, what asked it to open, and writes into the field last written in. */
const side: Slot<PanelProps> = (root, props) => {
  let current = props
  const open = element("p")
  const asked = element("p")
  const write = element("button", { type: "button" }, "Write into the field")
  write.addEventListener("click", () => current.open.field?.insert("from the probe panel"))
  const close = element("button", { type: "button" }, "Done with the probe")
  close.addEventListener("click", () => current.close())
  const box = element(
    "div",
    { className: "x:flex x:flex-col x:gap-2 x:p-4" },
    open,
    asked,
    write,
    close,
  )
  box.dataset.testid = "probe-panel"
  const show = (next: PanelProps) => {
    current = next
    const item = next.open.item
    open.textContent = `Probe panel ${next.layout} on ${next.open.path}, project ${next.open.project?.title ?? "none"}, ${item === null ? "no item" : `${item.kind} ${item.title}`}`
    asked.textContent = `Asked: ${next.request === null ? "nothing" : JSON.stringify(next.request.data)}`
    write.disabled = next.open.field === null
  }
  show(props)
  root.append(box)
  return { update: show, unmount: () => box.remove() }
}

export default defineWeb({
  available: (context) => {
    const on = writable(true)
    const ask = () =>
      void context.api.json<{ on: boolean }>("GET", "/available").then(
        (answer) => on.set(answer.on),
        () => {},
      )
    context.onRealtime("available", ask)
    ask()
    return on
  },
  panels: { side },
  actions: {
    // Offers the field's text back in capitals, to put over what it was offered on; text that says
    // "fail" fails, as a provider's refusal would.
    shout: async (target) => {
      const field = target.field
      if (field === null) return
      const selected = field.selection()
      const text = selected === "" ? field.text() : selected
      field.offer({
        title: "Probe shout",
        result: async () => {
          if (text.includes("fail")) throw new Error("The probe failed on purpose. Try again.")
          return text.toUpperCase()
        },
      })
    },
    look: (target, context) => context.panels.open("side", { looked: target.item?.title ?? "" }),
  },
  commands: { panel: (context) => context.panels.toggle("side") },
  pages: { "/": home, "/notes/:id": lazy(() => import("./note-page.ts")) },
  settings: {
    workspace: panel(() => "Probe workspace settings work."),
    user: panel((context) => `Probe settings of ${context.user?.name ?? "nobody"}.`),
  },
  docBlocks: { note: block },
  sections: {
    // On home: the newest note, or a line saying there is none.
    latest: (root, _props, context) => {
      const line = element("p", {}, "No notes yet.")
      root.append(line)
      void notes(context).then(
        (list) => {
          const last = list.at(-1)
          if (last !== undefined) line.textContent = last.body
        },
        () => {},
      )
      return { unmount: () => line.remove() }
    },
  },
  projectViews: {
    // Names its project, and keeps a count in the address, as a view keeps what it shows.
    notes: ((root, props) => {
      const line = element("p")
      const more = element("button", { type: "button" }, "Count up")
      let current = props
      const show = (next: ProjectViewProps) => {
        current = next
        line.textContent = `Probe view of ${next.projectSlug}, count ${next.search.get("count") ?? "0"}`
      }
      more.addEventListener("click", () => {
        const count = Number(current.search.get("count") ?? "0") + 1
        current.setSearch(new URLSearchParams({ count: String(count) }), { replace: true })
      })
      const box = element("div", { className: "x:flex x:flex-col x:gap-3 x:p-4" }, line, more)
      box.dataset.testid = "probe-view"
      show(props)
      root.append(box)
      return { update: show, unmount: () => box.remove() }
    }) satisfies Slot<ProjectViewProps>,
  },
  slashCommands: { "insert-note": () => "```probe.note\nhello from the probe\n```\n" },
  badges: {
    // Follows its realtime topic only while the sidebar shows the count.
    "/": (context) => {
      const count = writable(0)
      const refresh = () =>
        void notes(context).then(
          (list) => count.set(list.length),
          () => {},
        )
      return {
        get: count.get,
        subscribe: (listener) => {
          const stopCount = count.subscribe(listener)
          const stopRealtime = context.onRealtime("notes", refresh)
          refresh()
          return () => {
            stopCount()
            stopRealtime()
          }
        },
      }
    },
  },
  taskMarks: {
    // Every card gets one, so a board shows marks at their most; a realtime push changes them.
    status: (context, taskIds) => {
      const marks = writable<ReadonlyMap<string, TaskMark>>(new Map())
      const refresh = () =>
        void context.api
          .json<{ generation: number; marking: boolean }>("POST", "/marks", { taskIds })
          .then(
            ({ generation, marking }) => {
              if (!marking) return marks.set(new Map())
              const mark: TaskMark =
                generation % 2 === 0
                  ? { icon: "circle-dot", label: `Probe mark ${generation}` }
                  : { icon: "circle-check", label: `Probe mark ${generation}`, tone: "success" }
              marks.set(new Map(taskIds.map((id) => [id, mark])))
            },
            () => {},
          )
      return {
        get: marks.get,
        subscribe: (listener) => {
          const stops = [marks.subscribe(listener), context.onRealtime("marks", refresh)]
          refresh()
          return () => {
            for (const stop of stops) stop()
          }
        },
      }
    },
  },
  notifications: {},
})
