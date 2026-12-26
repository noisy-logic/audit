# Writing a component

A component is a folder that builds into a package (`<id>-<version>.zip`) the workspace owner
installs. It runs inside the server with the server's full rights, so treat its code with the same
care as the server's (see [0004](../decisions/0004-components.md)).

## Layout

```
components/hello/
  audit-component.json   the manifest, as shipped
  src/server.ts          server module (optional)
  src/web.tsx            web module (optional), React with the app's kit
  src/style.css          stylesheet (optional)
  migrations/*.sql       migrations of its own schema (optional)
```

Build it with:

```sh
bun packages/component-sdk/src/build.ts components/hello        # → components/dist/hello-1.0.0.zip
bun packages/component-sdk/src/build.ts components/hello --out /tmp/packages
```

The builder checks the manifest as the server does, bundles `src/server.ts` for Bun with its
dependencies, bundles the web module for the browser, copies the stylesheet and migrations, and
writes the zip deterministically: the same sources give the same bytes. `components/dist` is the
server's default `COMPONENTS_DIR` in development, and the container image builds every folder under
`components/` that has a manifest into `/app/components`.

## The manifest

`audit-component.json` is typed by `@audit/component-sdk/manifest`. The server refuses keys it does
not know.

```json
{
  "manifestVersion": 1,
  "id": "hello",
  "name": "Hello",
  "version": "1.0.0",
  "description": { "en": "Says hello.", "pt-BR": "Diz olá." },
  "engines": { "audit": ">=2.1.0 <4" },
  "server": "server.js",
  "web": "web.js",
  "style": "style.css",
  "migrations": "migrations",
  "permissions": ["members.read", "notifications"],
  "contributes": {
    "navigation": [{ "page": "/", "label": "Hello", "icon": "hand" }],
    "pages": [{ "path": "/", "title": "Hello" }],
    "search": { "title": "Greetings" }
  },
  "csp": { "connect-src": ["https://api.example.com"] },
  "permissionsPolicy": ["microphone"]
}
```

- `id`: lowercase letters, digits and `-`, starting with a letter, at most 40 characters. It names
  the schema (`component_hello`), the routes (`/api/components/hello/…`), the hooks
  (`/hooks/hello/…`) and the pages (`/x/hello/…`).
- `version`: semantic version. A higher version installs as an update; a lower one is refused.
- `engines.audit`: the audit versions it runs on, as an npm semver range.
- `permissions`: shown to the owner before installing. They inform; they are not enforced.
- `csp`: origins the web module needs, per directive (`connect-src`, `img-src`, `media-src`,
  `frame-src`). Only `https:` and `wss:` origins, with at most a `*.` subdomain wildcard;
  `script-src` cannot be extended.
- `permissionsPolicy`: browser features its pages use (`camera`, `microphone`, `display-capture`).

## The server module

```ts
import { defineServer } from "@audit/component-sdk/server"

export default defineServer({
  activate: async (host) => {
    host.http.route("GET", "/greetings", async ({ user }) => {
      const rows = await host.db.query("select text from greetings where user_id = $1", [user.id])
      return Response.json(rows)
    })
    host.jobs.handle("greet", async (data) => {
      const { userId } = data as { userId: string }
      await host.notifications.send({ userId, title: "Hello!", path: "/" })
    })
    await host.jobs.schedule("greet-everyone", "0 9 * * *")
    return async () => {
      // Stop timers and connections started above.
    }
  },
})
```

`activate` runs when the component is enabled and at every server start; the function it returns
runs when it is disabled, updated or the server stops. What the host offers:

| API                      | What it does                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `host.db`                | Queries (`$1` parameters) as the app's database role, with the component's schema first on the search path; `transaction` commits when its function resolves, rolls back when it rejects.                                                                                                                                            |
| `host.secrets`           | Values sealed under the server secret, re-sealed by `audit rotate-secret`.                                                                                                                                                                                                                                                           |
| `host.users`             | An active member by id, with their email for the component's own use; whether they may do an action (`doc.read`, `task.update`, …) on an entity (check it before returning app content: the host does not); and `search(viewerId, query, limit)`, at most 50 active members as the app's member directory shows them to that viewer. |
| `host.http.route`        | `/api/components/<id><path>` for signed-in members, with `:name` parameters. Writes need the app's origin like every API route. Bodies up to 10 MiB, or `{ maxBodyBytes }` (at most 100 MiB) as the fourth argument.                                                                                                                 |
| `host.http.hook`         | `/hooks/<id><path>` for anyone, without a session or origin check. Verify the caller yourself, for example with a signature or a secret. Bodies up to 1 MiB unless it sets `maxBodyBytes`.                                                                                                                                           |
| `host.jobs`              | `handle` (with an optional `{ timeLimitMs }`), `enqueue` (JSON data, optional `startAfter` and `singletonKey`) and `schedule` (cron, UTC). See [Jobs](#jobs).                                                                                                                                                                        |
| `host.events.on`         | App events such as `TaskChanged` after they commit. Best effort: an event published while the server stops is lost.                                                                                                                                                                                                                  |
| `host.notifications`     | A notification to one member's inbox, push and email, by their settings and quiet hours. The same `groupKey` within five minutes folds into one.                                                                                                                                                                                     |
| `host.realtime`          | Tells one member's open tabs that a topic changed. Send ids, never private content (8 KB at most).                                                                                                                                                                                                                                   |
| `host.search.provide`    | Results for the search palette, under the manifest's `contributes.search.title`. Return only what that person may see.                                                                                                                                                                                                               |
| `host.trail.record`      | An audit entry `component.<id>.<action>`, as the member who did it.                                                                                                                                                                                                                                                                  |
| `host.net.resolvePublic` | The public addresses of a host name someone typed; connect to a returned address, not the name again. Rejects with `code: "unresolved"` (no address or a failed lookup: retry later) or `code: "not_public"` (local, private, loopback or link-local).                                                                               |
| `host.log`               | Server logs, tagged with the component id.                                                                                                                                                                                                                                                                                           |

### Limits

| Call                                              | Time limit                                                               | Beyond it                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `activate`, module import                         | 30 s                                                                     | the component is marked failed                                  |
| its stop function                                 | 10 s                                                                     | logged; the server goes on                                      |
| a route or hook                                   | 30 s                                                                     | `504`; a throw answers `500`, logged                            |
| an event handler                                  | 30 s                                                                     | logged                                                          |
| a job                                             | 2 min, or its `timeLimitMs` up to 10 min                                 | the job fails and is retried                                    |
| a search provider                                 | 2 s                                                                      | its results are left out                                        |
| a `host.db` statement, or a transaction left idle | 30 s                                                                     | the statement fails; an idle transaction's connection is closed |
| a request body                                    | 10 MiB for routes, 1 MiB for hooks, unless the route sets `maxBodyBytes` | `413`                                                           |

A component's host stops answering once it is disabled, or when its `activate` took too long: its
calls reject, and a stop function `activate` returns late is still called.

## Jobs

Jobs run at least once, not exactly once: a run that fails, passes its time limit, or is cut short
by a restart runs again, so handlers must be safe to repeat. A failed job is retried up to 5 times,
about 30 seconds apart at first and doubling up to 10 minutes; then it is dropped. A component runs
one job at a time, and other components' jobs never wait for it. While a component is disabled its
enqueued jobs wait and run once it is enabled again, keeping their `startAfter` and
`singletonKey`; scheduled runs are skipped.

A handler gets the job's data and `{ signal }`, an `AbortSignal` aborted when the run passes its time
limit or the component stops. Stop the work then, for example by closing the connection it uses:

```ts
host.jobs.handle(
  "send",
  async (data, { signal }) => {
    const transport = connect(data)
    signal.addEventListener("abort", () => transport.close(), { once: true })
    await transport.send(data)
  },
  { timeLimitMs: 5 * 60_000 },
)
```

Until the handler settles, the component's job slot stays taken: neither its retry nor another of
the component's jobs runs beside it. A handler still running 4 minutes after its limit is let go;
the server logs it and shows it on the component, and only a restart ends it.

## Testing against the host's rules

`@audit/component-sdk/rules` exports what the host checks, for fake hosts in a component's own
tests: `secretNameProblem`, `secretValueProblem`, `jobNameProblem`, `topicProblem`,
`realtimeDataProblem`, `trailActionProblem`, `notificationProblem` and `userSearchProblem` (each
returns the refusal message or `null`); `userMatches`, whether a member matches a search, with
`emailVisible` and `seesAllEmails` for which emails a viewer sees; and the
limits `MAX_SECRET_BYTES`, `MAX_REALTIME_BYTES`, `MAX_NOTIFICATION_TITLE`,
`MAX_NOTIFICATION_BODY`, `MAX_USER_SEARCH_RESULTS` and `MAX_USER_SEARCH_QUERY`.

`host.users.search` follows the app's member directory. It lists every active member to any active
viewer, guests included, because the directory shows a guest everyone too. Emails follow the
directory as well: admins and the owner see everyone's, others only their own, and elsewhere a
result's `email` is `null`. The text matches names, and only the emails the viewer may see; results
whose name or visible email starts with it come first, then by name. An unknown or deactivated
viewer gets an empty list. `emailVisible(viewer, memberId)` and `seesAllEmails(role)` in the rules
state the same.

`host.users.get` returns the email whoever asks, since a component needs it for its own work (such
as sending mail). Do not show a member's email to someone who cannot see it in the app.

## Migrations

Files in the migrations folder run in name order (`0001_init.sql`, `0002_…`), each once, as the
database owner, with the component's schema first on the search path. All pending files of one
version run in one transaction: one failing file rolls them all back, so the update is refused and
the previous version keeps running. A file that already ran must not change; add a new one. Because
of the transaction, `CREATE INDEX CONCURRENTLY` cannot be used.

## The web module

`src/web.tsx` default-exports `defineWeb({ … })` from `@audit/component-sdk/web`. The app loads it
the first time one of the component's pages, settings panels, slash commands or doc blocks is shown,
or, for a component with navigation, once the page is idle (to read its badge). Navigation comes
from the manifest, so it shows before any of the component's code runs.

A complete example, with the manifest's `"web": "web.js"`, `"style": "style.css"` and these
contributions:

```json
"contributes": {
  "navigation": [{ "page": "/", "label": "Hello", "icon": "hand" }],
  "pages": [
    { "path": "/", "title": "Hello" },
    { "path": "/greeting/:id", "title": { "en": "Greeting", "pt-BR": "Saudação" }, "layout": "full" }
  ],
  "settings": ["user"],
  "slashCommands": [{ "id": "wave", "title": "Wave", "keywords": ["hello"] }],
  "docBlocks": [{ "type": "wave", "title": "Wave" }]
}
```

````tsx
import {
  defineWeb,
  PageHeader,
  SettingsCard,
  useHost,
  type ComponentDocBlockProps,
  type ComponentPageProps,
} from "@audit/component-sdk/web"
import { Button } from "@audit/ui/button.tsx"
import { useQuery } from "@tanstack/react-query"
import { lazy } from "react"

function Home() {
  const host = useHost()
  const greetings = useQuery({
    queryKey: ["hello", "greetings"],
    queryFn: async () => (await host.fetch("/greetings")).json() as Promise<{ text: string }[]>,
  })
  return (
    <>
      <PageHeader
        title="Hello"
        actions={<Button onClick={() => host.toast.success("Hi!")}>Say hi</Button>}
      />
      <ul className="x:flex x:flex-col x:gap-2 x:text-fg-muted">
        {greetings.data?.map((greeting) => (
          <li key={greeting.text}>{greeting.text}</li>
        ))}
      </ul>
    </>
  )
}

function Wave({ source, editable, onChange }: ComponentDocBlockProps) {
  return (
    <button
      className="x:rounded-md x:border x:px-2"
      disabled={!editable}
      onClick={() => onChange(`${source.trim()} 👋\n`)}
    >
      {source}
    </button>
  )
}

export default defineWeb({
  pages: {
    "/": Home,
    // Loaded only when opened: the builder puts it in a chunk beside web.js.
    "/greeting/:id": lazy(() => import("./greeting.tsx")),
  },
  settings: {
    user: () => <SettingsCard title="Greetings">{/* fields */}</SettingsCard>,
  },
  slashCommands: { wave: async () => "```hello.wave\nhello\n```\n" },
  docBlocks: { wave: Wave },
  badge: {
    topic: "greetings",
    count: async (host) => ((await (await host.fetch("/greetings")).json()) as unknown[]).length,
  },
})
````

### Places

| Contribution    | Where it shows                                                                                                                                                                                                                                                        |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pages`         | `/x/<id><path>`, with `params` (`:name` segments) and `search` (the query). The manifest title names the page in the breadcrumb and the tab. `layout: "page"` (default) gives the padded column of the app's pages; `"full"` the whole content area.                  |
| `navigation`    | The sidebar's Components group (also the phone drawer) and the command palette, with `badge.count(host)` beside it, read on load and whenever the server publishes `badge.topic`.                                                                                     |
| `settings`      | `user`: under Settings, for the person reading it. `workspace`: in the admin console, for admins; check permissions in your routes, the host does not.                                                                                                                |
| `slashCommands` | The doc editor's `/` menu, after the app's own. The command resolves to Markdown inserted at the cursor, or `null`.                                                                                                                                                   |
| `docBlocks`     | A fenced code block whose language is `<id>.<type>`. The stored Markdown is always the fence: while the component is missing, turned off, loading or broken the block shows its source. `onChange` replaces the fence's text; keep edits local and call it on commit. |
| `search`        | The search page and the palette list what `host.search.provide` returns, under `contributes.search.title`; a hit's `path` opens the component's page.                                                                                                                 |
| notifications   | `host.notifications.send({ path })` opens `/x/<id><path>` from the inbox and from push notifications.                                                                                                                                                                 |

`useHost()` gives the component's host: `locale` and `timezone` of the reader, `user`, `fetch(path)`
(its own routes), `apiUrl` and `href` for links, `navigate(path)` (its own pages), `toast` and
`onRealtime(topic, handler)` for `host.realtime.publish` on the server. `PageHeader`,
`SettingsCard`, `EmptyState` and `LoadingRows` are the app's own page parts.

### Shared modules

A bundle must not contain its own React: the builder replaces `react`, `react/jsx-runtime`,
`react-dom`, `@tanstack/react-query` (the app's query client is shared) and the UI kit modules
(`@audit/ui/button.tsx`, `dialog.tsx`, `menu.tsx`, … see `SHARED_MODULES` in
`packages/component-sdk/src/shared.ts`) with the app's copies. A bundle asks only for the exports it
uses; one that needs a module or export this version of audit lacks fails to load with a message
naming it, shown where the component would be. Other app modules (`react-dom/client`, kit modules
not in the list) are refused at build time. Everything else, such as icons, is bundled.

### Styles

Everything a component renders sits inside `[data-audit-component="<id>"]`, and so do the dialogs,
menus and tooltips of the kit it opens. Its own classes carry the `x:` prefix: `x:flex`,
`x:md:p-4`, `x:bg-surface`, `x:text-fg-muted`. The builder runs Tailwind over `src/` with the
kit's tokens and appends `src/style.css`, then scopes all of it to that element, in a cascade layer
after the app's own: a component's styles never reach the app, and the app's unprefixed classes and
the kit's components keep their look inside it. `@keyframes` and `@font-face` stay global: prefix
their names with the component's id.

### Failures

Each place a component renders has its own error boundary: a module that does not load within 15
seconds, or a page that throws, shows "<name> could not load" with the message and a retry, and the
rest of the app (its navigation, other components, the doc around a block) keeps working. A
component turned off while someone has its page open says so there. Web files are served from
`/components/<id>/<package sha256>/…`, so an update is never read from a stale cache.

## Testing

`apps/server/test/fixtures/components/probe` is a component that uses every host API and every
place in the app; `apps/server/test/components.test.ts` drives its server side through the real
server, and `apps/web/e2e/components.e2e.ts` installs it through the admin page and uses each
place. It is a working example.

`bun run check:engines` fails when a component in `components/` would refuse the version the
pending changesets lead to; CI runs it.
