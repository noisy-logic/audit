# Your first component

This page builds Hello, the smallest component worth having. It greets each person by name, counts
their visits, and lets an admin change the greeting. Its files are in
[`docs/components/example`](example); a test builds, installs and runs exactly these files, and
checks that this page shows them as they are.

## The folder

```text
example/
  package.json             depends on @audit/component-sdk
  audit-component.json     the manifest
  src/server.ts            the server module
  migrations/0001_visits.sql
  test/hello.test.ts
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
  "migrations": "migrations",
  "permissions": ["members.read"],
  "contributes": {
    "settings": {
      "workspace": [
        { "key": "greeting", "label": "Greeting", "type": "string", "default": "Hello" }
      ]
    },
    "personalData": [{ "table": "visits", "column": "user_id" }]
  }
}
```

- `id` names everything the component owns: its schema `component_hello`, its routes under
  `/api/components/hello/`, its pages under `/x/hello/`.
- `engines.audit` is the range of Audit versions it runs on. It must have an upper bound.
- `server` is the built server module inside the package. The builder makes `server.js` from
  `src/server.ts`.
- `permissions` is shown to the owner before installing. It informs; it does not restrict.
- `settings.workspace` declares one setting. Admins change it on the component's settings page;
  the host checks and stores it.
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
  },
})
```

- `register` only records the route. The handler runs later, for each request.
- `user` is the signed-in person. Routes are only reached by signed-in members.
- `host.db.query` runs SQL in the component's schema: `visits` is its own table.
- `host.settings.workspace.get` gives the stored value, or the default from the manifest.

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

## Build and install

```sh
bun packages/component-sdk/src/build.ts docs/components/example   # → components/dist/hello-1.0.0.zip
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

Next: [the manifest](manifest.md) in full, or [the server API](server-api.md) by task.
