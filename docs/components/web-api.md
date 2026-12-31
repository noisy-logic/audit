# Web API

A component's web half is one module, `src/web.ts` or `src/web.tsx`, that default-exports
`defineWeb({ … })` from `@audit/component-sdk/web`. The builder bundles it into the package's
`web.js` (the manifest's `web`), with the chunks of its `lazy(() => import(…))` parts beside it.

The app loads `web.js` once the component is enabled, for each signed-in person, after the shell
has drawn. A page's code, behind `lazy`, downloads only when the page opens. A workspace without
any component downloads nothing of this.

## Places

Every place the interface offers a component is either a **slot**, which the component draws, or
**data**, which the app draws. The manifest declares each place; the web module implements it
under the same key. The app refuses a module that implements an undeclared place or leaves out a
declared one, and says so where the component would show.

A slot is a function:

```ts
type Slot<P> = (
  element: HTMLElement,
  props: P,
  context: WebContext,
) => {
  update?: (props: P) => void
  unmount: () => void
}
```

It draws into `element` with any framework, or none. The app calls `update` when the same place
shows other props (another note, a block whose text changed) and `unmount` when the place goes;
without `update` it unmounts and mounts again. Whatever a slot started (a timer, a realtime
handler) it stops in `unmount`. If it throws, on mount, update or unmount, or its code fails to
load, the place shows "Notes could not load" (its own name), the message and **Try again**; nothing outside the
place is touched.

`solid(Component)` from `@audit/component-sdk/web/solid` makes a Solid component a slot. Its props
are a store, so `update` changes only what changed and the component keeps its state;
`useComponent()` gives the context. `lazy(() => import("./page.tsx"))` loads a slot on first use.

| Key            | Manifest                                 | Props                | Where                                                                                                   |
| -------------- | ---------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------- |
| `pages`        | `pages[].path`                           | `PageProps`          | `/x/<id><path>`, and items of its own types (`itemTypes[].page`)                                        |
| `settings`     | `settings.panels`                        | `SettingsPanelProps` | `/admin/x/<id>`, `/settings/x/<id>`, a project's settings, under the form the app draws from the fields |
| `docBlocks`    | `docBlocks[].type`                       | `DocBlockProps`      | a ` ```<id>.<type> ` fence in a doc                                                                     |
| `embeds`       | `itemTypes[].embed`                      | `EmbedProps`         | an item of its type embedded in a doc                                                                   |
| `sections`     | `sections[]` (`on: task`, `doc`, `home`) | `SectionProps`       | beside a task's or a doc's page, on home                                                                |
| `linkCards`    | `links[].card`                           | `LinkCardProps`      | a link its patterns match                                                                               |
| `sideViews`    | `sideViews[]`                            | `SideViewProps`      | the docs workspace's side pane                                                                          |
| `projectViews` | `projectViews[]`                         | `ProjectViewProps`   | `/p/<project>/x/<id>/<view>`                                                                            |
| `signIn`       | `signIn`                                 | `SignInProps`        | a sign-in provider's screen                                                                             |
| `panels`       | `panels[]`                               | `PanelProps`         | a panel of the whole app: beside the page from 1024 px, over it below, a sheet on phones                |

`actions` (manifest `actions[]`) is data the app draws: an entry in the menus of the places it
names, described under [Actions](#actions).

The app draws a page's frame: the title (the manifest's page title, or what the page sets with
`setTitle`), the breadcrumb back to the component's first page and the browser tab's name. A page
with `layout: "full"` in its manifest fills the content area, its height too, and draws its own
header, as a board does: one row with the title, the page's controls and its actions.

```tsx
import { PageHeader } from "@audit/kit/page"

;<PageHeader
  size="compact"
  phoneTitle={false}
  title="Calendar"
  toolbar={<Nav />}
  actions={<New />}
/>
```

### A page

```tsx
// src/web/notes.tsx
import type { PageProps } from "@audit/component-sdk/web"
import { solid, useComponent } from "@audit/component-sdk/web/solid"
import { createResource, For } from "solid-js"

const Notes = (props: PageProps) => {
  const notes = useComponent()
  const [list] = createResource(() =>
    notes.api.json<Array<{ id: number; body: string }>>("GET", "/notes"),
  )
  return (
    <For each={list()}>{(note) => <a href={notes.href(`/notes/${note.id}`)}>{note.body}</a>}</For>
  )
}
export default solid(Notes)

// src/web.tsx
export default defineWeb({ pages: { "/": lazy(() => import("./web/notes.tsx")) } })
```

#### Its first reads

The first time someone opens one of its pages, the app has to load the web module, then the page's
code, and only then does the page ask for its data: three waits in a row. A page can name the reads
it makes first, and the app starts them with its code instead of after it:

- In the manifest, the page's `reads`: GETs below the component's API (`/notes`, `/notes/:id`, `:id`
  being the page's parameter). They start as soon as the page is opened, alongside the web module.
- In the web module, `reads` by page path: a function of the page's address (`params`, `search`) and
  the context, for reads the manifest cannot name (a range of dates in the reader's time zone). They
  start as soon as the module is loaded, alongside the page's code.

```ts
// audit-component.json
{ "path": "/", "title": { "en": "Notes" }, "reads": ["/notes"] }

// src/web.tsx
export default defineWeb({
  pages: { "/": lazy(() => import("./web/notes.tsx")) },
  reads: { "/": (page) => [`/notes?tag=${encodeURIComponent(page.search.get("tag") ?? "")}`] },
})
```

Each read must be exactly the request the page then makes, path and query: the page's own `api.json`
or `api.fetch` of that URL gets the answer already on its way, once. A read nobody takes within 10
seconds is dropped, and every read waiting is dropped when the page writes or a realtime event
arrives, so a page never gets an answer older than a change it knows of. When the page's code is
already loaded (a page opened again), the page asks at once and nothing is read ahead. A function
that throws names nothing: the page reads for itself. The module may name reads only of pages its
manifest declares.

### A settings panel

```tsx
settings: {
  workspace: solid((props: SettingsPanelProps) => <p class="x:text-sm">Synced every hour.</p>)
}
```

### A doc block

```tsx
docBlocks: {
  chart: solid((props: DocBlockProps) => (
    <button disabled={!props.editable} onClick={() => props.onChange(`${props.source}\n42`)}>
      {props.source}
    </button>
  )),
}
```

### An embed

```tsx
embeds: {
  event: solid((props: EmbedProps) => <EventCard id={props.id} />)
}
```

### A section of a task or a doc, or on home

```tsx
sections: {
  attendees: solid((props: SectionProps) => <Attendees on={props.on} id={props.id} />)
}
```

The app draws the section's title. On home it is one of home's sections: its title is a level 2
heading, beside it a link to the component's first page (its first `navigation` entry), and below
it what the slot draws, which titles its own parts with level 3 headings and keeps to a few rows,
as home's own sections do. A section cannot hide itself: when there is nothing to show, it says so
in one quiet line.

### A link card

The app asks the component's link provider what the reader may see of the address and hands the
answer to the card: `view` is `visible` with the card, `hidden` (it may not exist, or the reader may
not see it; draw a line that says nothing of it), or `connect` with the page where the reader links
an account. `variant` is `card` under a description or a doc and `inline`, one compact row, in
comments and messages. When the thing changes (the provider's server calls
`host.links.invalidate`), the app asks again and the card gets the new `view` as an update.

```tsx
linkCards: {
  issue: solid((props: LinkCardProps) =>
    props.view.state === "visible" ? <IssueCard card={props.view.card} /> : <a href={props.url}>{props.url}</a>,
  ),
}
```

### A side view and a project view

```tsx
sideViews: { graph: lazy(() => import("./web/local-graph.tsx")) },
projectViews: { calendar: lazy(() => import("./web/project-calendar.tsx")) },
```

A project view is listed with the project's own views, in the sidebar and in the phone's drawer,
after Docs and before Settings, with its manifest `title` and `icon`, marked as the current page
while it is open. The app draws its frame as a board's: the breadcrumb to the project, the
project switcher (which opens the same view of the other project) and its pin, the tab's name and
the phone's way back. The view draws the rest, its own header included.

A project view keeps what it shows in its address as a page does: it reads `props.search` and
sets it with `props.setSearch(query, { replace: true })`, so a link or a reload shows the same
view.

Offline, a place whose code the browser never stored (opened for the first time, or without the
service worker) says it opens once back online, and loads by itself when the connection returns.
What the place read before stays in `context.queryClient` and shows offline.

### A panel

A panel belongs to the whole app, not to a page: the top bar has a toggle for each, named by the
manifest's `title` with its `icon`. One panel is open at a time. From 1024 px it sits beside the
page, which narrows for it, with a handle for its width; below, it opens over the page, as a sheet
on phones. It stays open from page to page (a reload too), and its width and open state are kept
for the person. Escape or Close closes it, and focus goes back to where it was. Its code loads the
first time it opens.

```ts
interface PanelProps {
  open: OpenContext // what the person has open, followed live
  request: PanelRequest | null // the last `context.panels.open(id, data)`, as `{ id, data }`
  layout: "side" | "over"
  close: () => void
}
```

`context.panels` opens, closes and toggles the component's own panels (`open(id, data?)`,
`close(id)`, `toggle(id)`, `isOpen(id)`); a command does it with `context.panels.toggle("chat")`.
`OpenContext` is `{ path, project, item, selection, field }`: the page's project, the task, doc or
channel it shows, what is selected on it (cards of a board), and the text field the person last
wrote in while it is still on the screen. Items are `{ kind, id, title }` and only ever what the
person may see. `context.openContext` gives the same outside a panel.

A text field (`TextField`) is any editor of the app: `selection()` and `text()` read it as
Markdown, `insert(markdown)` and `replace(markdown)` write into it as one step of its own undo, and
the app offers Undo in a notice. Both answer `false` when the field is gone or read-only.

### Actions

An action is an entry the app puts in its own menus. The manifest names where it is offered:

```json
"actions": [{ "id": "summarize", "title": { "en": "Summarize" }, "on": ["selection", "doc"] }]
```

| `on`                     | Where                                                         |
| ------------------------ | ------------------------------------------------------------- |
| `selection`, `text`      | an editor's selection bar or menu (doc, description, comment) |
| `composer`               | a message being written                                       |
| `column`                 | a board column's menu                                         |
| `task`, `doc`, `channel` | the item's menu                                               |
| `calendar`               | the calendar's menus                                          |

The web module runs it:

```ts
actions: {
  summarize: (target, context) => context.panels.open("chat", { ask: target.field?.selection() }),
  // Or hidden live while an admin turned its feature off:
  rewrite: { run: (target) => target.field?.replace("…"), shown: (context) => featureOn(context) },
}
```

`target` is `{ place, item, project, field }`; for text places `field` keeps the range the action
was offered on, so the answer can be written back after waiting for it.

### A sign-in screen

```tsx
signIn: solid((props: SignInProps) => (
  <a href={`/api/auth/oidc/start?to=${props.redirect}`}>Sign in</a>
))
```

### Without a framework

```ts
const page: Slot<PageProps> = (element, props, context) => {
  const text = document.createElement("p")
  text.textContent = `Hello from ${props.page}`
  element.append(text)
  const stop = context.onRealtime("changed", () => (text.textContent = "Changed"))
  return { unmount: () => (stop(), text.remove()) }
}
```

## Data the app draws

| Key             | Manifest                     | What the app does                                                      |
| --------------- | ---------------------------- | ---------------------------------------------------------------------- |
| (none)          | `navigation[]`               | a sidebar and palette entry for the page                               |
| `badges`        | `navigation[].badge`         | the count beside the entry: `(context) => Readable<number>`            |
| `commands`      | `commands[]`                 | palette entries: `(context) => void`                                   |
| (none)          | `shortcuts[]`                | keys (`g h`, `Mod+Shift+H`) that run one of its commands               |
| `menus`         | `menus[]` (`on`: item kinds) | an entry in those items' menus: `(target, context) => void`            |
| `slashCommands` | `slashCommands[]`            | the doc editor's `/` menu: `(context) => Markdown or null`             |
| `notifications` | `notifications[].kind`       | where one of its notifications opens: `(target) => app path or null`   |
| `taskMarks`     | `taskMarks[].id`             | a sign on tasks' cards: `(context, taskIds) => Readable<Map>`          |
| `actions`       | `actions[]` (`on`: places)   | entries where the app offers them: [below](#actions-on-text-and-items) |

````ts
badges: {
  "/": (context) => {
    const count = writable(0)
    const refresh = () => void context.api.json<number>("GET", "/unread").then(count.set)
    return {
      get: count.get,
      // Followed only while the sidebar shows it.
      subscribe: (listener) => {
        const stops = [count.subscribe(listener), context.onRealtime("unread", refresh)]
        refresh()
        return () => stops.forEach((stop) => stop())
      },
    }
  },
},
commands: { compose: (context) => context.navigate("/compose") },
menus: { "add-to-calendar": (target, context) => context.navigate(`/new?task=${target.id}`) },
slashCommands: { today: () => "```calendar.agenda\ntoday\n```\n" },
notifications: { reminder: (target) => `/x/calendar/?event=${target.entityId}` },
````

### Actions on text and items

An action (`contributes.actions`: `{ id, title, on, icon? }`) is offered where its `on` says. The
app draws it in the menu that place already has; nothing shows while none is offered.

| `on`                     | Where                                                                          | `target.field` |
| ------------------------ | ------------------------------------------------------------------------------ | -------------- |
| `selection`              | the editor's selection bar (a doc, a task's description, a comment, a message) | the selection  |
| `text`                   | a doc's menu, the menu under a description or a comment being written          | the whole text |
| `composer`               | beside a message being written, in a channel or a thread                       | the message    |
| `column`                 | a board column's menu (`item.parent` is the board)                             | `null`         |
| `task`, `doc`, `channel` | the item's menu                                                                | `null`         |
| `calendar`, `event`      | drawn by the component that shows them (below); `target.period` with both      | `null`         |

`(target, context) => void` runs it; `{ run, shown }` also says, live, whether it is offered now
(a feature an admin turned off), always under `available`. `target.item` is what it was offered
on: `{ kind, id, title, parent? }`, `parent` naming what the id alone does not (a thread's
channel, a column's board). Load its code when it runs (`await import(...)`): nothing of it
downloads before.

A field reads `selection()` and `text()` as Markdown and keeps the range the action was offered
on, also while the action waits for an answer:

- `insert(markdown)` and `replace(markdown)` write at once, as one step of the field's undo, with
  Undo in a notice too.
- `offer({ title, result, choice?, replaces? })` shows the text under the selection (under the whole
  text when none) as a preview, the selection marked meanwhile: **Replace**, **Insert below**,
  **Copy**, **Try again** and **Discard** (also Escape, which selects the text again). Nothing in
  the field changes before the person picks one. `result(signal, choice)` makes the text; a
  rejection shows its message, so say what to do. `choice` is one option the person may change
  (the language of a translation), which makes the text again; `replaces: false` leaves Replace
  out (a summary). When the selected text changed in between, by the person or anyone editing the
  doc, Replace is withdrawn: what someone else wrote is never written over.

```ts
actions: {
  shout: (target) => {
    const field = target.field
    if (field === null) return
    const text = field.selection() || field.text()
    field.offer({ title: "Shouted", result: async () => text.toUpperCase() })
  },
},
```

A component that shows items of its own offers the app's actions on them with
`context.actionsFor(place, { item, period? })`: a `Readable` list of `{ id, label, icon, run }`,
every component's (its own too), followed live. It draws them in its own menu and knows none of
them by name; the calendar lists them for an event (`event`, `period` when it is: an all-day
event's whole days) and for the days it shows (`calendar`, `period` those days). The list is empty
until its code is in, loaded with the first `actionsFor`. In tests, `setOffered(place, actions)` of the test context sets the
list, and `testTextField(text)` records what was `offer`ed (`offers`) and written (`changes`).

### Marks on tasks' cards

A board can hold thousands of cards, so a mark is data, not a slot: the component answers, the app
draws. The board, My tasks (both layouts) and the task list draw each mark as one 14 px icon in the
card's facts line (in a row, after the title), in the card's quiet colour or its `tone`, with
`label` read out by screen readers and, in the list, shown on hover.

```ts
type TaskMarks = (
  context: WebContext,
  taskIds: ReadonlyArray<string>,
) => Readable<ReadonlyMap<string, TaskMark>>

interface TaskMark {
  icon: TaskMarkIcon // "circle-dot", "circle-check", "git-merge", "pause", … (TASK_MARK_ICONS)
  label: string // "Pull request merged", in the reader's language; at most 120 characters
  tone?: "neutral" | "info" | "success" | "warning" | "danger"
}
```

What a component author must know:

- **Only cards in view are asked.** Lists are virtual: a card that is drawn asks, and the cards that
  came into view within 60 ms are asked in one call of at most 100 tasks. Expect many calls of a few
  dozen ids as the person scrolls, never the whole board; answer each with one request to the
  server (`POST` the ids), not one per task.
- **`subscribe` starts the work, its return stops it.** The app subscribes when it calls, and
  unsubscribes 20 s after the last of those cards left the view; scrolling back within that time
  asks nothing. Fetch on subscribe, follow `onRealtime` while subscribed, and patch: a change of
  one task asks for that task alone. The app compares marks by value and redraws only the cards
  whose mark changed, so a new `Map` with the same marks costs nothing.
- **Leave out tasks without a mark**; the map may hold only some of `taskIds`.
- **The answer is per reader.** The server route checks that the person may read each task and
  gives only what they may see of it: the mark is on everyone's board.
- **The icon tells the state.** Give each state its own icon; the tint is only a second hint
  (WCAG 1.4.1). A mark with an unknown icon or an empty label is dropped, an unknown tone is
  `neutral`, and nothing of the component's markup reaches the card.
- **Keep it out of `web.js`.** The function is in the entry module, but what it needs can load on
  the first `subscribe` with `import()`, as GitHub's does.

```ts
taskMarks: {
  tracking: (context, taskIds) => {
    const marks = writable<ReadonlyMap<string, TaskMark>>(new Map())
    const ask = (ids: ReadonlyArray<string>) =>
      void context.api
        .json<Record<string, TaskMark>>("POST", "/marks", { taskIds: ids })
        .then((answer) => {
          const kept = [...marks.get()].filter(([id]) => !ids.includes(id))
          marks.set(new Map([...kept, ...Object.entries(answer)]))
        })
    return {
      get: marks.get,
      subscribe: (listener) => {
        const stops = [
          marks.subscribe(listener),
          context.onRealtime("changed", (data) => {
            if (typeof data === "string" && taskIds.includes(data)) ask([data])
          }),
        ]
        ask(taskIds)
        return () => stops.forEach((stop) => stop())
      },
    }
  },
},
```

The probe test component marks every card; `components.e2e.ts` measures a board of 2,000 cards at
4x CPU slowdown with and without marks.

## Whether its places apply: `available`

```ts
available?: (context: WebContext) => Availability | Readable<Availability>
type Availability = boolean | "settings"
```

While it says `false`, nothing of the component exists for the person: no navigation, command,
shortcut, panel, action, menu entry, slash command, section, embed or card. Only its workspace
settings stay, for those who configure it, so that it can be made to work (an admin connects a
provider there). `"settings"` keeps the person's own settings too: a person who turned it off
for themselves turns it on again there. It may change its answer at any time; the places come and
go at once, an open panel too. `context.availability` is what its server's
`host.http.availability` answered for this person, kept current: the list of components is
fetched again whenever one is enabled, disabled or updated. A change only the component knows
(an admin's switch, a person's own) reaches open tabs through its own realtime topic. The
assistant's rule:

```ts
available: (context) => {
  const answer = writable<Availability>(availabilityOf(context.availability.get()))
  context.availability.subscribe(() => answer.set(availabilityOf(context.availability.get())))
  context.onRealtime("availability", () =>
    context.api.json("GET", "/availability").then((next) => answer.set(availabilityOf(next))),
  )
  return answer
},
```

where `availabilityOf` answers `true` when its server says AI is there, `"settings"` when the
person turned it off, and `false` otherwise.

## The context

| Member          | What it gives                                                                                                                                                                                                                                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `componentId`   | its id                                                                                                                                                                                                                                                                                                                                                                                      |
| `locale`        | the person's language (`pt-BR`)                                                                                                                                                                                                                                                                                                                                                             |
| `timeZone`      | the person's time zone                                                                                                                                                                                                                                                                                                                                                                      |
| `user`          | `{ id, name, role }`; `null` only on a sign-in screen                                                                                                                                                                                                                                                                                                                                       |
| `api`           | its own routes, `/api/components/<id>/…`: `fetch`, `json(method, path, body?, headers?)` (rejects with `ComponentApiError`), `url`. Sent as the app's requests are: a write finishes after the page closes, or "Leave site?" asks first                                                                                                                                                     |
| `onRealtime`    | `(topic, handler)` for each `host.realtime.publish` of its server; returns the stop                                                                                                                                                                                                                                                                                                         |
| `queryClient`   | the app's query cache; keys starting with its id are its own                                                                                                                                                                                                                                                                                                                                |
| `messages`      | `(catalogs) => (key) => text`: its own words in the person's language, English last                                                                                                                                                                                                                                                                                                         |
| `theme`         | `Readable<"light" \| "dark">`, followed live                                                                                                                                                                                                                                                                                                                                                |
| `token`         | a design token's value now (`color-accent`, `radius-md`)                                                                                                                                                                                                                                                                                                                                    |
| `toast`         | the app's toasts: `{ title, description?, tone?, action? }`                                                                                                                                                                                                                                                                                                                                 |
| `confirm`       | the app's confirm dialog: `Promise<boolean>`                                                                                                                                                                                                                                                                                                                                                |
| `href`          | the app address of one of its pages                                                                                                                                                                                                                                                                                                                                                         |
| `navigate`      | opens one of its pages                                                                                                                                                                                                                                                                                                                                                                      |
| `open`          | opens any app path, or an item by reference                                                                                                                                                                                                                                                                                                                                                 |
| `itemHref`      | where an item opens; `undefined` when restricted or deleted                                                                                                                                                                                                                                                                                                                                 |
| `pickItem`      | the app's item picker, `({ types, title?, linked? }) => Promise<PickedItem \| null>`: a dialog with the quick search over the items of `types` (`task`, `doc`, a component's own) the person may see, recent ones first, leaving out the ids in `linked` (what is linked already); `{ id, type, title, href }` of the one picked, `null` when closed. Loaded the first time it is asked for |
| `overlay`       | `(slot) => Promise<void>`: draws one of its own slots over the page the person is on (a dialog a menu entry or a section's button opens), with the app's words and cache; the slot gets `{ close }` and calls it once its dialog has closed. Resolves then                                                                                                                                  |
| `openDailyNote` | opens the daily note of a day (`YYYY-MM-DD`): the person's own, or a project's with `{ projectId }`; the app makes it from the daily template the first time. Rejects when the server refuses (the project's daily notes are off)                                                                                                                                                           |
| `withProof`     | runs a request and, when the server asks the person to confirm it is them, asks and runs it again with `Reauth-Proof`                                                                                                                                                                                                                                                                       |
| `availability`  | what its server's `host.http.availability` said for this person                                                                                                                                                                                                                                                                                                                             |
| `panels`        | opens, closes and toggles its own panels: `open(id, data?)`, `close(id)`, `toggle(id)`, `isOpen(id)`                                                                                                                                                                                                                                                                                        |
| `openContext`   | `Readable<OpenContext>`: what the person has open (project, item, selection, the text field last written in)                                                                                                                                                                                                                                                                                |
| `actionsFor`    | `(place, { item, period? })`: the actions the app has for one of its items, followed live ([actions](#actions-on-text-and-items))                                                                                                                                                                                                                                                           |
| `richText`      | the app's rich text: `edit(element, props)` draws its editor, `view(element, { value })` its reader; loaded the first time one is drawn                                                                                                                                                                                                                                                     |
| `links`         | its own link providers as the person sees them: `preview(addresses)` (at most 20) and `search(link, query, limit?)`, with the app's caches and limits. `links.changed` on `onRealtime` names keys to ask for again                                                                                                                                                                          |

### Rich text

A field of rich text (an event's description, a note) uses the app's own editor: links, mentions,
`#34`, embeds and Markdown shortcuts work as everywhere in the app, and the value is the JSON the
server's `host.richText` reads. Neither the editor nor the reader is in the component's bundle;
they download the first time one is drawn, and a quiet placeholder shows until then. From Solid:

```tsx
import { RichText, RichTextEditor } from "@audit/component-sdk/web/solid"

<RichTextEditor label="Description" value={saved()} onChange={(doc) => setDraft(doc)} />
<RichText value={event().description} />
```

`value` is where the editor starts; a new `value` replaces the text, so pass the saved text, not
the one `onChange` just reported. Without Solid, `context.richText.edit(element, props)` and
`context.richText.view(element, { value })` return `{ update, unmount }` like a slot.

### Dialogs and other portals

The kit's dialogs, popovers and menus draw at the end of the page, outside the component's place,
where its stylesheet does not reach. Wrap the component's own markup inside them in `Scoped`:

```tsx
import { Scoped } from "@audit/component-sdk/web/solid"

;<Dialog open={open()} onOpenChange={setOpen} title="New event">
  <Scoped>
    <form class="x:flex x:flex-col x:gap-4">…</form>
  </Scoped>
</Dialog>
```

Answers are typed by the caller (`api.json<Note[]>(…)`): routes on the server return plain
`Response`s, so there is no schema to carry the types across. Keep the shapes in one module both
halves import.

## What it imports, and what it gets from the context

What keeps state, in a module or in the document, exists once: in the app. A second copy inside a
bundle would keep a second state the app never sees: toasts nobody shows, a stack of dialogs of
its own (so Escape would close the app's dialog and the component's at once, and focus and the
scroll lock would fight), a context no provider fills. So each import is one of three kinds.

**The app's own copy.** The builder turns each import into a read of the app's module; the app
loads a module a component asks for once, and every component uses that one download:

| Import                                                   | What it is                                                                                          |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `solid-js`, `solid-js/web`, `solid-js/store`             | the app's Solid: a component lives in the app's reactive graph and owner tree                       |
| `@tanstack/query-core`                                   | the app's TanStack Query, the one `context.queryClient` is made of: observe it with `QueryObserver` |
| `@audit/kit/<module>`, every module of the [kit](kit.md) | the app's kit, with its Kobalte: one stack of dialogs and menus, the app's words                    |
| `@audit/web-core/i18n`                                   | the app's language                                                                                  |
| `@audit/web-core/toast`                                  | the app's toaster; the same as `context.toast`                                                      |
| `@audit/web-core/announce`                               | the app's one polite live region for screen readers                                                 |

**Its own copy.** Helpers that keep nothing are bundled: `@audit/web-core/errors`,
`@audit/web-core/format`, `@audit/web-core/links`, `@audit/web-core/list-navigation`,
`@audit/web-core/path`, `@audit/web-core/platform`, `@audit/web-core/reduced-motion`,
`@audit/web-core/store`, and any other package (`@tanstack/solid-query`, `lucide-solid`). A
component that wants solid-query's hooks wraps its tree in its own `QueryClientProvider` with
`context.queryClient`.

**Refused.** Any other import of web-core, and these packages, fail the build with a message that
names what to use instead:

| Import                                                                                                         | Use instead                                            |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `@audit/web-core/api`, `preload`, `query-client`, `queries`, `query`, `route-data`, `upload`                   | `context.api`, `context.queryClient`                   |
| `@audit/web-core/writes`                                                                                       | `context.api`, covered by "Leave site?"                |
| `@audit/web-core/reauth`                                                                                       | `context.withProof`                                    |
| `@audit/web-core/connection`, `realtime/*`                                                                     | `context.onRealtime`                                   |
| `@audit/web-core/theme`                                                                                        | `context.theme`, `context.token`                       |
| `@audit/web-core/entity-links`                                                                                 | `context.itemHref`, `context.open`                     |
| `@audit/web-core/person-storage`, `sign-out`, `locale`                                                         | `context.user`, `context.locale`                       |
| `@audit/web-core/web-features`, `navigation`, `actions/*`, `palette/*`, `shortcuts/*`, `inbox`, `extensions/*` | the places of its manifest, implemented in `defineWeb` |
| the stores of the app's screens (`sidebar`, `board/*`, `chat/*`, `docs/*`, `editor/*`…)                        | its own state, kept by its server or its own module    |
| `@kobalte/core/*`                                                                                              | the kit                                                |
| `@tanstack/solid-router`                                                                                       | `context.href`, `context.navigate`                     |
| `@audit/kit/kit.css`, `@audit/kit/tokens.css`                                                                  | nothing: the app's stylesheet has them                 |
| a part of Solid the app does not share (`solid-js/h`)                                                          | `solid-js`, `solid-js/web`, `solid-js/store`           |

A small page that uses the kit's button, table, dialog, menu and field is 1.2 KB gzipped in its
own `web.js`; the kit it uses is the app's, about 37 KB the first time any screen or component
needs those parts. With its own copy of the kit it would be 45 KB, downloaded again for each
component.

A bundle records the versions of Solid and TanStack Query it was built against. When it loads, it
compares them once with the app's: on another minor it refuses to run and says it needs a build for this version of
Audit.

## Workers

A web worker is started by its address beside the module that starts it:

```ts
new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" })
```

The builder bundles each `*.worker.ts` named so on its own into the package's `chunks` folder and
points the address at it, so it is served like the bundle's other chunks, from the app's origin
(the Content-Security-Policy allows no `blob:` worker). Start it from code that loads with `lazy`
or `import()`: the build refuses a worker started from `web.js` itself, whose address would not
reach the `chunks` folder. A worker is one of the component's own sources: an address outside
`src`, or one that names no file, fails the build, and a worker is held to the same imports as the
rest of the bundle. A worker that fails to load raises `error` on its `Worker` object only: catch
it there and let that place show what it can without it. The graph's layout runs this way.

## Turning on, off and updating

Enabling, disabling and updating take effect without a reload, in every open tab of every person.
A component turned off loses its places at once; an open page of it says "Notes was turned off".
An update is a new package hash, so a new address for `web.js`: the previous version's places and
stylesheet go before the new one loads. The service worker keeps component files by that address,
so a cached copy is never stale.

## Security

Components are trusted code ([decision 0004](../decisions/0004-components.md)). The server serves
`web.js`, its chunks and its stylesheet only for an enabled component, only at the hash recorded at
install, only to signed-in members, as `text/javascript` or `text/css` with `nosniff`. The app's
Content-Security-Policy is unchanged: bundles come from the app's own origin. The app never puts
markup from server data into the page as HTML; a component that does is responsible for it.

## Testing

`mountSlot(slot, props, options)` from `@audit/component-sdk/testing/web` mounts a slot into the
test's document with a context held in memory: `routes` answers its API calls, `links` and
`linkSearch` what `context.links` answers, `pick` what the person picks in `pickItem` (left out,
they close it), and the result
records toasts, navigations, the daily notes it opened (`dailyNotes`) and the pickers it asked for
(`picks`), delivers realtime messages with `publish`, and counts realtime
handlers still subscribed (`listeners()`), so a test can check that `unmount` left nothing behind.
See the example's [web test](first-component.md#the-test).
