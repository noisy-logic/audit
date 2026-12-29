# Your first component

This page builds Hello, the smallest component worth having. It greets each person by name, counts
their visits, lets an admin change the greeting, and has a page, a settings panel, a doc block and
a link card of its own. Its files are in [`docs/components/example`](example/audit-component.json); a
test builds, installs and runs exactly these files, and checks that this page shows them as they
are.

## The folder

```text
example/
  package.json             depends on @audit/component-sdk, @audit/kit and solid-js
  audit-component.json     the manifest
  src/server.ts            the server module
  src/web.tsx              the web module: its places in the interface
  src/web/                 the Solid components the web module draws
  src/style.css            its own CSS, beside the `x:` classes it uses
  migrations/0001_visits.sql
  test/hello.test.ts       the server half, on a test host
  test/web/                the web half, mounted in a test
```

## The manifest

<!-- file: example/audit-component.json -->

```json
{
  "manifestVersion": 2,
  "id": "hello",
  "name": "Hello",
  "version": "1.0.0",
  "description": { "en": "Greets each person and counts their visits." },
  "engines": { "audit": ">=2.0.0 <4" },
  "server": "server.js",
  "web": "web.js",
  "style": "style.css",
  "migrations": "migrations",
  "permissions": ["members.read"],
  "contributes": {
    "navigation": [{ "page": "/", "label": "Hello", "icon": "sparkles" }],
    "pages": [{ "path": "/", "title": "Hello" }],
    "settings": {
      "workspace": [
        { "key": "greeting", "label": "Greeting", "type": "string", "default": "Hello" }
      ],
      "panels": ["workspace"]
    },
    "docBlocks": [{ "type": "greeting", "title": "Greeting" }],
    "links": [
      {
        "id": "greeting",
        "title": "Greeting",
        "patterns": ["https://hello.example/greetings/:name"],
        "card": true
      }
    ],
    "personalData": [{ "table": "visits", "column": "user_id" }]
  }
}
```

- `id` names everything the component owns: its schema `component_hello`, its routes under
  `/api/components/hello/`, its pages under `/x/hello/`.
- `engines.audit` is the range of Audit versions it runs on. It must have an upper bound.
- `server` and `web` are the built modules inside the package. The builder makes `server.js`
  from `src/server.ts` and `web.js` from `src/web.tsx`.
- `permissions` is shown to the owner before installing. It informs; it does not restrict.
- `navigation` and `pages` put Hello in the sidebar and give it a page at `/x/hello`.
- `settings.workspace` declares one setting. Admins change it on the component's settings page;
  the host draws the field, checks and stores it. `panels` adds Hello's own panel under it.
- `docBlocks` lets a doc hold a ````hello.greeting``` fence that Hello draws.
- `links` makes addresses like `https://hello.example/greetings/Mia` into cards; `card` says
  Hello draws them itself.
- `personalData` says which of its tables hold a person's data, and in which column. The host
  puts those rows in the person's export and deletes them with the person, even when the
  component is turned off.

## The table

<!-- file: example/migrations/0001_visits.sql -->

```sql
create table visits (
  user_id uuid primary key,
  count int not null
);
```

Migrations run once each, in name order, in the component's own schema, when it is installed or
updated. Never change a migration that has shipped: add a new one.

## The server module

<!-- file: example/src/server.ts -->

```ts
import { defineComponent } from "@audit/component-sdk/server"

export default defineComponent({
  register: (host) => {
    // GET /api/components/hello/greeting, for signed-in people.
    host.http.route("GET", "/greeting", async ({ user }) => {
      const greeting = (await host.settings.workspace.get<string>("greeting")) ?? "Hello"
      const [visit] = await host.db.query<{ count: number }>(
        `insert into visits (user_id, count) values ($1, 1)
         on conflict (user_id) do update set count = visits.count + 1
         returning count`,
        [user.id],
      )
      return Response.json({ text: `${greeting}, ${user.name}!`, visits: visit?.count ?? 1 })
    })
    // Links to https://hello.example/greetings/<name> become cards anyone may see.
    host.links.provide("greeting", {
      parse: (url) => url.pathname.split("/")[2] || null,
      resolve: async (keys) =>
        Object.fromEntries(
          keys.map((name) => [
            name,
            {
              state: "visible",
              card: {
                kind: "Greeting",
                title: `Hello, ${name}!`,
                url: `https://hello.example/greetings/${name}`,
              },
            },
          ]),
        ),
    })
  },
})
```

- `register` only records the route and the link provider. The handlers run later.
- `user` is the signed-in person. Routes are only reached by signed-in members.
- `host.db.query` runs SQL in the component's schema: `visits` is its own table.
- `host.settings.workspace.get` gives the stored value, or the default from the manifest.
- `host.links.provide` answers for the addresses its manifest's link patterns match.

## The interface

<!-- file: example/src/web.tsx -->

```tsx
import { defineWeb } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { lazy } from "@audit/component-sdk/web"
import { GreetingBlock } from "./web/block.tsx"
import { GreetingCard } from "./web/card.tsx"
import { WorkspacePanel } from "./web/settings.tsx"

export default defineWeb({
  // The page's code downloads when the page opens.
  pages: { "/": lazy(() => import("./web/page.tsx")) },
  settings: { workspace: solid(WorkspacePanel) },
  docBlocks: { greeting: solid(GreetingBlock) },
  linkCards: { greeting: solid(GreetingCard) },
})
```

Each key fills a place the manifest declares, by the same name; the app refuses a web module that
fills something else or leaves a declared place empty. `solid(Component)` makes a Solid component
a slot, drawn with the app's own Solid; `lazy` keeps the page's code out of `web.js` until the
page opens. The page:

<!-- file: example/src/web/page.tsx -->

```tsx
import type { PageProps } from "@audit/component-sdk/web"
import { solid, useComponent } from "@audit/component-sdk/web/solid"
import { Button } from "@audit/kit/button"
import { createResource, Show } from "solid-js"
import { texts } from "./texts.ts"

interface Greeting {
  readonly text: string
  readonly visits: number
}

/** Hello's page: the greeting from its server, and how often this person came. */
export const HelloPage = (_props: PageProps) => {
  const hello = useComponent()
  const t = hello.messages(texts)
  const [greeting, { refetch }] = createResource(() => hello.api.json<Greeting>("GET", "/greeting"))
  return (
    <Show when={greeting()}>
      {(current) => (
        <div class="x:flex x:flex-col x:items-start x:gap-4">
          <p class="x:text-2xl">{current().text}</p>
          <p>
            {t("visits")}: {current().visits}
          </p>
          <Button onClick={() => void refetch()}>{t("again")}</Button>
        </div>
      )}
    </Show>
  )
}

export default solid(HelloPage)
```

`useComponent()` is the component's context: `api` calls its own routes, `messages` picks its
texts in the person's language. Classes with the `x:` prefix are the component's own, built into
a stylesheet that applies only inside its places; the kit's components look as they do in the app.
[The web API](web-api.md) lists every place and everything the context offers.

## The test

<!-- file: example/test/hello.test.ts -->

```ts
import { afterAll, beforeAll, expect, test } from "bun:test"
import { createTestHost, member, readManifest, type TestHost } from "@audit/component-sdk/testing"
import { join } from "node:path"
import server from "../src/server.ts"

const dir = join(import.meta.dir, "..")
let host: TestHost

beforeAll(async () => {
  host = await createTestHost({
    manifest: await readManifest(dir),
    migrations: join(dir, "migrations"),
  })
  await host.start(server)
})

afterAll(() => host.close())

test("greets the person and counts their visits", async () => {
  const mia = member("Mia")
  host.people.add(mia)
  const first = await host.call(mia, "GET", "/greeting")
  expect(await first.json()).toEqual({ text: "Hello, Mia!", visits: 1 })

  await host.changeSettings({ scope: "workspace" }, { greeting: "Welcome" })
  const second = await host.call(mia, "GET", "/greeting")
  expect(await second.json()).toEqual({ text: "Welcome, Mia!", visits: 2 })
})
```

The test host gives the component a fresh database of its own and the same rules as the real
server, without starting the app. Run it with:

```sh
TEST_DATABASE_URL=postgres://audit:audit@127.0.0.1:5432/audit bun test docs/components/example
```

The web half mounts each slot in a test with `mountSlot`, its API answered by the test:

<!-- file: example/test/web/hello-web.test.tsx -->

```tsx
import "./dom.ts"
import { expect, test } from "bun:test"
import { mountSlot } from "@audit/component-sdk/testing/web"
import web from "../../src/web.tsx"

/** Lets the fake server's answers (promises, no timers) reach the page. */
const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
}

test("the page shows the greeting from the server and asks again", async () => {
  let visits = 0
  const page = await mountSlot(
    web.pages!["/"]!,
    { page: "/", params: {}, search: new URLSearchParams(), setTitle: () => {} },
    { routes: () => ({ text: "Hello, Mia!", visits: ++visits }) },
  )
  await settle()
  expect(page.element.textContent).toContain("Hello, Mia!")
  expect(page.element.textContent).toContain("Visits: 1")
  page.element.querySelector("button")!.click()
  await settle()
  expect(page.element.textContent).toContain("Visits: 2")
  page.unmount()
  // Its own element, not the whole page: other tests share the document.
  expect(document.body.contains(page.element)).toBe(false)
})

test("the block shows its text and makes it louder, in the person's language", async () => {
  const changes: Array<string> = []
  const block = await mountSlot(
    web.docBlocks!.greeting!,
    { source: "Hi\n", editable: true, onChange: (source: string) => void changes.push(source) },
    { locale: "pt-BR" },
  )
  expect(block.element.textContent).toContain("Hi")
  const louder = block.element.querySelector("button")!
  expect(louder.textContent).toBe("Mais alto")
  louder.click()
  expect(changes).toEqual(["Hi!"])
  block.update({ source: "Hi!", editable: false, onChange: () => {} })
  expect(block.element.querySelector("button")).toBeNull()
  block.unmount()
})
```

## Build and install

```sh
bun packages/component-sdk/src/build.ts docs/components/example   # → docs/components/dist/hello-1.0.0.zip
```

The server installs packages from `COMPONENTS_DIR` (`components/dist` in development). Only the
owner installs, and confirms with their password:

```sh
curl -b "$OWNER_COOKIE" -H "content-type: application/json" \
  -d '{"file":"hello-1.0.0.zip","password":"…"}' \
  https://audit.example/api/admin/components/install
```

Uploading a zip instead works only when the server sets `COMPONENT_UPLOADS=true`.

Then, signed in:

```sh
curl -b "$COOKIE" https://audit.example/api/components/hello/greeting
# {"text":"Hello, Mia!","visits":1}
```

Next: [the manifest](manifest.md) in full, or [the server API](server-api.md) and [the web API](web-api.md) by task.
