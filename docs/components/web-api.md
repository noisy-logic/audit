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
load, the place shows "<Name> could not load", the message and **Try again**; nothing outside the
place is touched.

`solid(Component)` from `@audit/component-sdk/web/solid` makes a Solid component a slot. Its props
are a store, so `update` changes only what changed and the component keeps its state;
`useComponent()` gives the context. `lazy(() => import("./page.tsx"))` loads a slot on first use.

| Key            | Manifest                           | Props                | Where                                                                                                   |
| -------------- | ---------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------- |
| `pages`        | `pages[].path`                     | `PageProps`          | `/x/<id><path>`, and items of its own types (`itemTypes[].page`)                                        |
| `settings`     | `settings.panels`                  | `SettingsPanelProps` | `/admin/x/<id>`, `/settings/x/<id>`, a project's settings, under the form the app draws from the fields |
| `docBlocks`    | `docBlocks[].type`                 | `DocBlockProps`      | a ` ```<id>.<type> ` fence in a doc                                                                     |
| `embeds`       | `itemTypes[].embed`                | `EmbedProps`         | an item of its type embedded in a doc                                                                   |
| `sections`     | `sections[]` (`on: task` or `doc`) | `SectionProps`       | beside a task's or a doc's page                                                                         |
| `linkCards`    | `links[].card`                     | `LinkCardProps`      | a link its patterns match                                                                               |
| `sideViews`    | `sideViews[]`                      | `SideViewProps`      | the docs workspace's side pane                                                                          |
| `projectViews` | `projectViews[]`                   | `ProjectViewProps`   | `/p/<project>/x/<id>/<view>`                                                                            |
| `signIn`       | `signIn`                           | `SignInProps`        | a sign-in provider's screen                                                                             |

The app draws a page's frame: the title (the manifest's page title, or what the page sets with
`setTitle`), the breadcrumb back to the component's first page and the browser tab's name.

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

### A section of a task or a doc

```tsx
sections: {
  attendees: solid((props: SectionProps) => <Attendees on={props.on} id={props.id} />)
}
```

### A link card

```tsx
linkCards: {
  issue: solid((props: LinkCardProps) => <IssueCard url={props.url} />)
}
```

### A side view and a project view

```tsx
sideViews: { graph: lazy(() => import("./web/local-graph.tsx")) },
projectViews: { calendar: lazy(() => import("./web/project-calendar.tsx")) },
```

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

| Key             | Manifest                     | What the app does                                                    |
| --------------- | ---------------------------- | -------------------------------------------------------------------- |
| (none)          | `navigation[]`               | a sidebar and palette entry for the page                             |
| `badges`        | `navigation[].badge`         | the count beside the entry: `(context) => Readable<number>`          |
| `commands`      | `commands[]`                 | palette entries: `(context) => void`                                 |
| (none)          | `shortcuts[]`                | keys (`g h`, `Mod+Shift+H`) that run one of its commands             |
| `menus`         | `menus[]` (`on`: item kinds) | an entry in those items' menus: `(target, context) => void`          |
| `slashCommands` | `slashCommands[]`            | the doc editor's `/` menu: `(context) => Markdown or null`           |
| `notifications` | `notifications[].kind`       | where one of its notifications opens: `(target) => app path or null` |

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

## Whether its places apply: `available`

```ts
available?: (context: WebContext) => boolean | Readable<boolean>
```

While it says `false`, nothing of the component exists for the person: no navigation, command,
shortcut, menu entry, slash command, section, embed or card. It may change its answer at any
time; the places come and go at once. `context.availability` is what its server's
`host.http.availability` answered for this person, kept current: the list of components is
fetched again whenever one is enabled, disabled or updated. The assistant's rule:

```ts
available: (context) => {
  const on = writable(false)
  const follow = () => on.set((context.availability.get() as { ready?: boolean } | null)?.ready === true)
  follow()
  context.availability.subscribe(follow)
  return on
},
```

## The context

| Member         | What it gives                                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `componentId`  | its id                                                                                                                             |
| `locale`       | the person's language (`pt-BR`)                                                                                                    |
| `timeZone`     | the person's time zone                                                                                                             |
| `user`         | `{ id, name, role }`; `null` only on a sign-in screen                                                                              |
| `api`          | its own routes, `/api/components/<id>/…`: `fetch`, `json(method, path, body?, headers?)` (rejects with `ComponentApiError`), `url` |
| `onRealtime`   | `(topic, handler)` for each `host.realtime.publish` of its server; returns the stop                                                |
| `queryClient`  | the app's query cache; keys starting with its id are its own                                                                       |
| `messages`     | `(catalogs) => (key) => text`: its own words in the person's language, English last                                                |
| `theme`        | `Readable<"light" \| "dark">`, followed live                                                                                       |
| `token`        | a design token's value now (`color-accent`, `radius-md`)                                                                           |
| `toast`        | the app's toasts: `{ title, description?, tone?, action? }`                                                                        |
| `confirm`      | the app's confirm dialog: `Promise<boolean>`                                                                                       |
| `href`         | the app address of one of its pages                                                                                                |
| `navigate`     | opens one of its pages                                                                                                             |
| `open`         | opens any app path, or an item by reference                                                                                        |
| `itemHref`     | where an item opens; `undefined` when restricted or deleted                                                                        |
| `withProof`    | runs a request and, when the server asks the person to confirm it is them, asks and runs it again with `Reauth-Proof`              |
| `availability` | what its server's `host.http.availability` said for this person                                                                    |

Answers are typed by the caller (`api.json<Note[]>(…)`): routes on the server return plain
`Response`s, so there is no schema to carry the types across. Keep the shapes in one module both
halves import.

## What it shares with the app

Solid (`solid-js`, `solid-js/web`, `solid-js/store`), the kit's words (`@audit/kit/strings`) and
web-core's language (`@audit/web-core/i18n`) are the app's own: the builder turns every import of
them into a read of the app's copy, so a component lives in the app's reactive graph and owner
tree. The rest of the kit and of web-core it uses is bundled into its `web.js`, so it costs the app
nothing and draws exactly as the app does, with the app's stylesheet. Other packages, the query
client's Solid bindings and the router included, are bundled too; a component that wants
`@tanstack/solid-query`'s hooks wraps its tree in its own `QueryClientProvider` with
`context.queryClient`, and moves between pages with `context.navigate`.

A bundle records the Solid version it was built against. When it loads, it compares it once with
the app's: on another minor it refuses to run and says it needs a build for this version of
Audit. The builder refuses an import of a part of Solid the app does not share (`solid-js/h`).

## Turning on, off and updating

Enabling, disabling and updating take effect without a reload, in every open tab of every person.
A component turned off loses its places at once; an open page of it says "<Name> was turned off".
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
test's document with a context held in memory: `routes` answers its API calls, and the result
records toasts and navigations, delivers realtime messages with `publish`, and counts realtime
handlers still subscribed (`listeners()`), so a test can check that `unmount` left nothing behind.
See the example's [web test](first-component.md#the-test).
