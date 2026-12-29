# Testing

`@audit/component-sdk` gives two ways to test a component. Use the first for almost everything; use
the second for what only the whole app can show (rights, search, the inbox).

## Fast tests: `@audit/component-sdk/testing`

`createTestHost({ manifest, migrations })` gives a `ServerHost` without the app. It creates a fresh
Postgres database for the component's schema (from `TEST_DATABASE_URL`) and applies its
migrations. It keeps the real host's rules: `register` may not do I/O, only declared jobs, events,
services and links are accepted, names and sizes are checked, routes time out, jobs are retried,
hooks run in order with their fail policy, and what the code registers must match the manifest.
Core's services (items, tasks, docs, chat…) are kept in memory and recorded.

Who reads an item follows core's rule, without projects: a person reads an item granted to them;
a restricted one only so or as its creator; one outside any project (`parentId: null`) only so;
anything else as its parent, and everyone reads what sits in a project. `host.items.readable` and
`host.items.readableSql` both answer by it. The test database also has core's `public."user"`,
`public.entities`, `public.projects` and `public.teams` with only an `id`, holding the people you
add and the items the component makes, so a migration may name them in a foreign key as on the
server (projects and teams stay empty).

Start the component with `host.start(server)` and stop with `host.close()`. Then:

| To                                       | Use                                                                                                                                                                                    |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add people, and call routes as them      | `host.people.add(member("Mia"))`, `host.call(user, "GET", "/path")`, `host.personFor(userId)`, `host.crossedPersonFor(userId, { assistant })`                                          |
| Call a public hook                       | `host.callHook(method, path)`                                                                                                                                                          |
| Run jobs                                 | `host.runJobs()`, `host.jobQueue`, `host.scheduled`, `host.abortJobs()`                                                                                                                |
| Deliver an event                         | `host.emit({ type, entityId, … })`                                                                                                                                                     |
| Run a before-hook or transformer         | `host.runHook(name, input)`, `host.runTransformer(name, value)`                                                                                                                        |
| Change settings as a person would        | `host.changeSettings({ scope: "workspace" }, { key: value })`                                                                                                                          |
| Resolve links as the host does           | `host.linkKey(address)`, `host.resolveLinks(userId, keys)` (cards in the person's `locale`), `host.searchLinks(id, userId, query)`, `host.invalidations`                               |
| Revoke a delegation as its person        | `host.revokeDelegation(id)`                                                                                                                                                            |
| Stand in for another component's service | `host.provideService(ref, impl)`, `host.withdrawService(id)`                                                                                                                           |
| Stand in for an implementer              | `host.provideImplementation(ref, componentId, impl)`, `host.withdrawImplementation(id, componentId)`; its own: `host.implementation(ref)`                                              |
| Run its CLI commands and demo data       | `host.runCommand(name, args)`, `host.runSeeds(ownerId)`, `host.personalExport(userId)`                                                                                                 |
| Read item routes and search              | `host.itemRoutes(type, ids)`, `host.searchProvider()`, `host.ranker()`                                                                                                                 |
| Ask what it tells the interface          | `host.availability(userId)`: what `host.http.availability` answers for the person, `null` without it                                                                                   |
| See what it did                          | `host.sql`, `host.logs`, `host.sentNotifications`, `host.published`, `host.trailEntries`, `host.emitted`, `host.calls`, `host.itemStore`, `host.secretValues`, `host.userSecretValues` |
| Fake the network                         | `host.dns`, `host.resolved`, `host.remote` (what `host.net.fetch` reaches, by origin)                                                                                                  |
| Check the manifest against the code      | `host.registered()`, or `checkContributions(manifest, server)`                                                                                                                         |
| Call its sign-in provider directly       | `host.signInProvider()`: what `host.auth.provider` registered; its `host.auth.fetch` is plain `fetch` here                                                                             |

The [example's test](first-component.md#the-test) is a complete one.

Inside `host.transaction` and `host.db.transaction` the test host refuses `fetch` and `host.net`
calls with an error, as on the server they would hold a database connection while they wait
([Store data](server-api.md#store-data)); make them before or after the transaction.

A route that calls `endWhenUnreadable(itemIds)` behaves as on the server
([Answer requests](server-api.md#answer-requests)): once the person may no longer read one of
those items, its streamed body ends and its `signal` fires. In the test host an item stops being
readable when it is removed, made restricted, or its grant to the person is revoked
(`host.items.remove`, `update`, `revoke`); an item that is already unreadable ends the request at
once. For example:

```ts
const reader = (await host.call(mia, "GET", `/answer?item=${itemId}`)).body!.getReader()
await host.items.revoke(host.self, itemId, { userId: mia.id })
expect((await reader.read()).done).toBe(true)
```

`host.items.text` and `host.items.textFor` hold only the component's own items here, and both need
`content.read_all` in the manifest.

Bind JSON as text and cast it in SQL (`$1::text::jsonb`): the test database's driver would send a
string bound to `$1::jsonb` as a JSON string, where the server's sends it as the document.

## Against the real server: `@audit/component-sdk/testing/server`

`startTestServer({ components: [dir] })` starts the whole app on a fresh database, builds the
component folders you name and installs them as the owner. `server.addMember(name, role)` adds a
person and signs them in; `server.fetch(method, path, cookie, body)` calls the app as them; `server.proof(cookie, action)`
gives the headers for a request that asks to confirm it is really you;
`server.install(dir)` installs or updates a component as the owner does: it inspects the package,
then installs it with its hash and every permission it asks for; `server.restart()` restarts on
the same database; `server.stop()` ends it. Pass `enable` (`["assistant"]`) to turn on official
components (`calendar`, `assistant`, `graph`), which a fresh workspace does not have: each is
installed from the bundled folder as the component store does; name one of them there, not in
`components`, which would build and install it from its folder. `server.enable(id)` does the same
later in a test. Pass `limits` to shorten time limits, and
`privateHosts` (`["<component>=<host>:<port>"]`) for the private addresses a component may reach
with `host.net.fetch`, as `COMPONENT_PRIVATE_HOSTS` lists them.

These tests take seconds each. Use them to check what people see: who gets which card, which
search hits, which notifications.

## Running them

```sh
TEST_DATABASE_URL=postgres://audit:audit@127.0.0.1:5432/audit bun test path/to/component
```
