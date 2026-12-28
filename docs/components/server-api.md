# The server API

Everything a component reaches of Audit comes through `host`, typed by `ServerHost` in
`@audit/component-sdk/server`. Calls return promises of plain data. A test checks that this page
names every member of `ServerHost`.

Two rules hold everywhere:

- **`register` records, `activate` starts.** In `register` call only the methods that record a
  handler (`host.http.route`, `host.jobs.handle`, `host.events.on`, `host.links.provide`, …). Any
  call that reads or writes is refused until `activate`. Recording handlers in `activate` works
  too.
- **Act through a handle.** Calls that change core's data take an `Acting` handle as their first
  argument: `request.person` in a route, a person from `host.delegations.use` in a job, or
  `host.self` for the component itself. The host checks the person's rights at that moment, and
  the audit log shows the component acting for them. A component never names a person by a bare
  id to act as them.

The basics: `host.id`, `host.version` and `host.url` (the app's public address) describe where it
runs; `host.log.info`, `warn` and `error` write to the server's log with the component's id.

## Store data

`host.db` runs SQL in the component's own schema, `component_<id>`, with the tables its migrations
made. `host.db.query(text, params)` runs one statement with `$1`-style parameters;
`host.db.transaction(async (tx) => …)` commits when the function resolves and rolls back when it
throws. Statements have a time limit of 30 seconds.

`host.transaction(async (tx) => …)` is one transaction for its own SQL _and_ core's services: `tx`
has `query`, `items`, `tasks`, `docs`, `chat` and `emit`. If anything throws, both sides roll back.
Core's statements in it use core's tables even when the component has a table of the same name.

Never call the network (`fetch`, another service, `host.net`) inside `host.transaction` or
`host.db.transaction`: the transaction holds a database connection for as long as the call waits,
and a few such waits can take every connection and stop the whole server. Fetch first, then write
in a short transaction. The host shields itself: all components together hold at most 4 of the
server's connections at once (further statements and transactions wait their turn), and a
transaction is cut off and rolled back after 60 seconds.

Show only what a person may read. `host.items.readableSql(userId, "item_id")` gives a SQL condition
for the component's own queries:

```ts
const rooms = await host.db.query(
  `select * from rooms where ${host.items.readableSql(user.id, "item_id")}`,
)
```

## Answer requests

`host.http.route(method, path, handler)` serves `/api/components/<id><path>` to signed-in members.
The handler gets `request`, `params` (`:name` segments), `query`, `user` (the signed-in person:
id, name, email, role, locale), `person` (the handle to act as them), `signal` and
`endWhenUnreadable`. Return a `Response`. Bodies are limited to 10 MB unless the route sets
`maxBodyBytes`.

`signal` fires when the request's hold on the person ends. Stop what the request started when it
fires; `person` is refused from that moment, and a streamed body ends with it. The hold ends:

- when the response is done: a streamed body once it ends, or when the browser goes away;
- at once on this instance and the others when the person's session ends, they are deactivated
  or their workspace role changes;
- when their rights differ from those the request started under (role, workspace permissions,
  permissions on projects, the component's own). These are compared again on every access change,
  whenever the instances' signal connection comes back (a notice lost while it was down is caught
  then), and once a minute;
- when they may no longer read an item the route passed to `endWhenUnreadable(itemIds)`: removed
  from the channel, project or team, the item's access revoked, the item deleted. That is checked
  when it is called, on every access change, and once a minute.

Not covered: what a stream drew from items it did not name. If an answer is built from several
items, name each of them; otherwise check `host.items.readable` yourself before you send more.

`host.http.hook(method, path, handler)` serves `/hooks/<id><path>` without a session, for
webhooks from other services. Check the caller yourself (a signature). A path declared in
`aliases` is also served at that path itself.

`host.http.availability(handler)` tells the interface whether the component is there for a person
when the app starts, so it asks no component one by one before it draws: `handler(userId)` returns
any JSON value, which `GET /api/components` carries as the component's `availability` (the
assistant answers whether there is AI for them). It is asked for every person who loads the app,
alongside the other components, and cut off after 2 seconds; then, when it throws, or without a
handler, `availability` is `null`. Keep it to a read or two. In tests, `host.availability(userId)`
answers as core asks it.

## Act for a person

- In a route, `person` acts for the signed-in person, until the route's `signal` fires. Keeping it
  for later does not work: a later call through it is refused.
- `host.people.get(userId)`, `host.people.search(viewerId, text, limit)` and
  `host.people.can(userId, action, itemId)` read members and their rights on an item. For a list ask
  once, `host.people.allowed(userId, action, itemIds)` gives the ids (of at most 1,000) the person
  may do it on, and load projects with `host.projects.list(userId)`.
  `host.people.holds(userId, permission, projectId?)` checks one of the component's own
  permissions (`book` for `rooms:book`).
- Away from a request (a job), the person must have agreed first. `host.delegations.grant(person,
  purpose)` stores their consent and returns its id; `host.delegations.use(id)` gives a handle when
  it still holds (not revoked, the person active and meeting the two-factor policy), and rejects
  otherwise. The handle is checked the same way on every call, so it ends with the delegation.
  People see and revoke their delegations; `host.delegations.list()` lists them, and
  `host.delegations.onRevoked(handler)` tells the component when one is revoked, by the person or by
  an admin, so it can drop what it kept. `host.delegations.revoke(id)` revokes one itself.
- `host.self` acts as the component alone: it may create and change only items of its own types.

## Own an item type

Declare the type in `contributes.itemTypes`, then give it a resolver:

```ts
host.items.define("room", {
  routes: async (ids) =>
    rows(ids).map((room) => ({
      id: room.item_id,
      href: `/rooms/${room.item_id}`,
      title: room.title,
    })),
  index: async (ids) =>
    rows(ids).map((room) => ({ id: room.item_id, title: room.title, text: room.notes })),
})
```

Its items are rows of core's items: grants, links, backlinks, search, the trail and deletion work
for them as for tasks and docs.

A resolver may say more:

- A route's `startsAt` (a date) makes links to a dated item, such as an event, show its day.
- `index` may give `content`, the item's rich text in the editor's JSON: its mentions, links and
  wikilinks become the item's references, so the things it names show it among their backlinks.
- `named(names)` answers which live items a written `[[Name]]` names (`names` in lowercase),
  whoever may see them; core keeps what the reader may see, and two equal answers leave the link
  unresolved. With `namedByTitle: true`, a plain `[[Title]]` that no doc answers may name one of
  them, as `[[Weekly sync]]` names an event series.
- `contributes.itemLinks` declares columns that tie its items together besides their parent (an
  edited occurrence and its series): retention purges them together.

Grants on an item of a container type (`container: true`) flow down to the items under it, as on
a board: `host.items.grant(as, roomId, { userId }, "viewer")` lets that person read the room's
bookings too.

Its own lists filter by what a person may read in SQL, and page by key:

```ts
const page = await host.db.query(
  `select item_id, title from bookings
   where ${host.items.readableSql(userId, "item_id")} and item_id > $1
   order by item_id limit $2`,
  [after, limit],
)
```

One change across core and its own tables goes in `host.transaction`: creating an item, its
grants, its history and its own rows commit together or not at all.

```ts
await host.transaction(async (tx) => {
  const id = await tx.items.create(person, { type: "booking", title, parentId: roomId })
  await tx.query("insert into bookings (item_id, room_id, note) values ($1, $2, $3)", [
    id,
    roomId,
    note,
  ])
  await tx.items.grant(person, id, { userId: guest }, "viewer")
  await tx.items.record(person, id, "booking.created")
  await tx.items.reindex([id])
})
```

What a new project gets (a calendar of its own, say) is made on a durable `ProjectChanged`
(`data.kind` is `created`): it reaches the component once per project, also for the projects
that existed before it was installed, so the handler must be idempotent.

- `host.items.create(as, { type, title, parentId, restricted? })` returns the new id.
  `parentId: null` makes a container of its own outside any project (a person's calendar): any
  active member may start one, and nobody reads it until the component grants it (as `host.self`,
  in the same `host.transaction`).
- `host.items.update(as, itemId, patch, { version? })` changes one and returns its new version;
  with `version`, a change made from another version is refused with a `Conflict`. An empty patch
  only marks it changed (search reads `index` again). `remove` bins one with what lies under it
  (a calendar's events); `grant` and `revoke` change one;
  `host.items.record(as, itemId, action, details)` adds to its history; `host.items.reindex(ids)`
  asks search to read `index` again.
- `host.items.create` may take `creatorOf: itemId`, another of its own items: the new item keeps
  that item's creator instead of the person acting (the part of a series someone else splits off
  stays its creator's, who may still delete it). `host.items.titled(type, titles)` lists its own
  live items of a type by their lowercase title, at most 100 titles at once: what `named` answers
  from.
- `host.items.details(ids)` reads its own items back as core keeps them, deleted ones too: title,
  version, creator and dates, at most 1,000 per call. Show them only to people `readableSql` or
  `readable` lets see them.
- `host.references.set(as, itemId, "scheduled_for", targetIds)` sets which tasks, docs or threads
  one of its items is scheduled for; the targets show it among their backlinks. A target the
  person cannot read is never removed. Also in `host.transaction` as `tx.references.set`.
- `host.richText.mask(userId, texts)` gives rich text as a person may see it (links to things
  they may not read lose their title); `host.richText.store(as, text, previous?)` checks and
  cleans what a person wrote and puts back the titles they could not see from `previous`.
- `host.tasks.due(userId, { from, to, projectId? })` lists the tasks a person sees that are due
  in the window (at most a year), for a calendar.
- `host.people.team(teamId)` answers a live team's scope (`projectId`, `null` for a workspace
  team). `host.people.teams(viewerId)` lists the teams that person may see, as the app lists
  them (`{ id, name, projectId }`, by name): what an invitation picker offers. `host.people.holds` also takes core's workspace permissions by name (`teams.manage`).
- `host.people.exports(fn)` adds sections of its own to a person's export of their data while it
  runs; `fn(userId)` answers JSON, only what that person may see.
- A bundled component that takes over a built-in feature keeps its bare names:
  `itemTypes[].bare` and `notifications[].bare` in the [manifest](manifest.md). A notification
  of a bare kind names its item (`itemId`).
- `host.items.get(userId, itemId)` reads any item as a person may see it (its type, title, parent
  and project), or `null`. `host.items.readable(userId, ids)` filters many at once.
- `host.references.from` and `to`, and `host.tags.of`, read links and tags as a person may see
  them.

### Read many items and links at once

For a view over the whole workspace (a map of links, a report), these read core's and other
components' items as one person may see them. An item they may not read is left out of every
answer and counted nowhere, so no page, cap or error tells it apart from one that does not exist.

- `host.items.types()` lists the item types registered now, core's and those of the components
  that run, each with its `componentId` (`null` for core's) and whether it is a `container`,
  `linkable` and `searchable`. A disabled component's types are not among them.
- `host.items.list(userId, query)` pages through the live items of `types` (1 to 100) the person
  may read, most recently changed first: `projectId`, `under` (a folder or another container, at
  any depth), `tag` (with the tags under it), `updatedFrom` and `updatedTo` narrow it; `limit` is
  1 to 5,000 (500 by default). Each item comes with its `href`, `startsAt` (an event's start) and
  `updatedAt`. Pass the answer's `next` back as `after` for the next page; `null` means no more.
- `host.items.describe(userId, itemIds)` reads up to 5,000 items the same way, by id.
- `host.references.page(userId, { itemIds, among?, after?, limit? })` reads the links from or to
  up to 5,000 items whose both ends the person may read, once per source, target and kind, up to
  50,000 a page (10,000 by default), with `next` as above. Each end is checked once however many
  links reach it, so 100,000 links of 5,000 items take two calls. With `among: true` it reads only
  the links whose both ends are among `itemIds`, which only those are checked for: the edges of a
  graph whose nodes you already have.
- `host.tags.items(userId, paths, limit)` lists the items carrying exactly one of `paths` (at most
  100), each once per tag, most recently changed first, at most `limit` (1 to 5,000).

```ts
const { items } = await host.items.list(userId, { types: ["doc", "task"], projectId, limit: 2000 })
let after: string | null = null
do {
  const page = await host.references.page(userId, { itemIds: items.map((i) => i.id), after })
  links.push(...page.references)
  after = page.next
} while (after !== null)
```

The [graph](graph.md) is built on these.

Core's own data is reached the same way, as a person: `host.tasks` (`get`, `findByRef`, `list`,
`columns`, `create`, `update`, `move`, `comment`, `link`), `host.docs` (`get`, `content`,
`paragraph`, `create`, `rename`, `edit`, `editParagraph`, `comment`, `unlinkedMentions`,
`linkMention`), `host.chat` (`get`,
`recent`, `post`, `edit`), `host.projects`
(`get`, `list`, `channel`) and `host.files` (`get`). `host.chat.get` answers a message's channel
and the root of the thread it replies in (`threadRootId`, `null` for a message that is not a
reply). `host.chat.recent(userId, channelId, limit, { threadRootId? })` reads a channel's latest
messages, or a thread's root and latest replies.

- `host.tasks.list(userId, query)` lists the live tasks the person sees that match every condition
  of `query`, most recently changed first: `assignee` (a person's id), `open` (not done),
  `projectId`, `boardId`, `updatedFrom` and `updatedTo` (changed in that window), and `limit` (1 to
  200, 50 by default). `{ assignee: userId, open: true }` is the person's own work; `{ projectId,
  updatedFrom }` what changed in a project lately. Each task has its `priority` and `updatedAt`.
- `host.tasks.link(as, taskId, targetId, kind)` links two tasks as the task panel does (`blocks`,
  `relates` or `duplicates`): `as` needs to edit `taskId` and read `targetId`.
- `host.docs.content(userId, docId)` reads a doc as the person may: its `markdown` (links to what
  they may not read keep their place and lose their title), plain `text`, a `contentHash`, and its
  `author`: who answers for its content (the person who last edited it, else its owner, else
  `null`); `null` when they may not read it. `host.docs.edit(as, docId, { markdown, baseContentHash? })`
  replaces its content, kept as a version in its history; with the hash it read, an edit of a doc
  changed since fails with `_tag: "Conflict"`.
- `host.docs.paragraph(userId, docId, quote)` finds the paragraph (heading, list item…) holding a
  passage: its `blockId`, a `blockHash` and its text; `null` when the doc does not hold it.
  `host.docs.editParagraph(as, docId, { blockId, blockHash, quote, replacement, commentId? })`
  replaces the passage inside that paragraph only, while the paragraph is unchanged: changes
  elsewhere in the doc do not matter, and a changed or removed paragraph fails with
  `_tag: "Conflict"`. With `commentId`, the comment on the doc that suggested the edit is resolved
  once it is made, so a suggestion shows as done where it sits in the doc.
- `host.docs.comment(as, docId, { markdown, quote? })` comments on a doc, on a passage when
  `quote` is given. Made as `person.assistant()`, the comment shows that the assistant wrote it for
  them: the way a component leaves a suggestion visible in the doc.
- `host.docs.unlinkedMentions(userId, docId)` lists the other docs the person may read that name
  the doc (its title or an alias) in plain text without linking it, best match first, as the
  doc's side panel does: each with its `sourceId`, `sourceTitle`, the name as written, a
  `snippet`, how often (`count`) and whether the person may edit it (`canLink`); `null` when they
  may not read the doc. `host.docs.linkMention(as, docId, sourceId)` turns the first one in
  `sourceId` into a `[[wikilink]]`, as the panel's Link does; it fails with `_tag: "Conflict"`
  once the source no longer names it unlinked. Both rewrite what people wrote, so neither
  `editParagraph` nor `linkMention` is the assistant's to do on its own.
- `host.chat.recent(userId, channelId, limit)` reads the latest messages with text of a channel
  (1 to 100) as the channel shows them, each with its author's name and plain text; `null` when
  the person may not read it.
- `host.projects.channel(userId, projectId)` answers the project's channel (its first public one)
  while the person may read both; `null` otherwise.
- Markdown written through these services (a task's description, a comment, a message, a doc's
  content) resolves its `[[wikilinks]]` among what the acting person may read, from the place it
  is written in: `[[Doc title]]`, `[[Doc title#Heading]]`, `[[engineering#142]]`, `[[@Name]]`,
  `[[~channel]]`. A target id written into it that they may not see is dropped, and the link stays
  unresolved, as for pasted or imported Markdown. `host.richText.resolveLinks(userId, markdown)`
  does the same for text the component keeps itself (an answer): it returns lossless Markdown
  whose link comments carry the targets, or the text unchanged when nothing resolved.

### Projects and task refs

A project's `slug` is its address (`/p/engineering`), made from its name; it changes when the
project is renamed, so keep a project's `id`, never its slug. A task is named by its **ref**, the
project's slug and the task's number: `engineering#142`. `TaskSummary` has `ref` and `number`;
`ref` is `null` when the person may read the task but not see its project, whose name may be
confidential, and then the task is `#142` to them. `host.tasks.findByRef(userId, ref)` finds a
task by its ref, in any case; an old slug of a project the person may see leads there too, and
nothing leads to a project they may not see.

Make and read refs only with `@audit/component-sdk/refs`, the same module core uses, never by hand:

- `taskRef(slug, number)` writes `engineering#142`; `shortTaskRef(number)` writes `#142`, the name
  inside its own project.
- `parseTaskRef(text, project?)` reads one ref (or `#142` when `project` is the slug it belongs
  to) into `{ slug, number }`, or `null`.
- `findTaskRefs(text, project?)` finds every ref in running text, by GitHub's rules for what may
  stand around one: `owner/repo#142` is GitHub's, never a task.

Old keys (`ENG-142`) lead nowhere: a component that stored them should keep task ids instead.

`host.tasks.columns(userId, boardId)` lists a board's columns in order, each with its `id`, `name`
and `category` (`backlog`, `todo`, `in_progress`, `done`, `canceled`), its `wipLimit` (`null`
without one) and `taskCount`, or `null` when the person may not read the board. Columns are renamed, moved and deleted: keep a column's id only as a
preference, and look for a column of the category you want when it is gone.

`host.tasks.update` and `move` take an optional `{ reason }` that the task's history shows with
the change: `{ text, link? }`, where `text` is a localized text that may contain `{link}` and
`link` is `{ id, key }` of one of its link providers. Only the key is stored. Each reader of the
history, and of the audit log, sees the thing's title where they may see its card and "a linked
item" otherwise, in their own language:

```ts
await host.tasks.move(person, taskId, doneColumnId, {
  reason: {
    text: { en: "Closed with {link}", "pt-BR": "Fechada com {link}" },
    link: { id: "issue", key },
  },
})
```

## React to changes

- `host.events.on(type, handler, { durable })` handles core's events (`TaskChanged`, …) or
  another component's (`rooms:booked`). With `durable: true` every event is delivered at least
  once, even across a crash, with the same `event.id` when it is delivered again: keep handlers
  idempotent. Name another component's event with
  `eventRef<Booked>("rooms:booked")` to get typed `event.data`.
- `host.events.emit(name, data)` publishes one of its own declared events as `<id>:<name>`.
  Inside `host.transaction` use `tx.emit`: the event goes out only if the transaction commits.
- `host.hooks.before(name, handler)` runs before a change of the app, such as
  `message.beforeCreate`. It may answer changed fields (`{ markdown }`) or a refusal
  (`{ reject: "…" }`), within 2 seconds. A content hook that fails is skipped; an invite hook that
  fails refuses the invite.
- `host.hooks.transform("search.results", fn)` reorders or drops search hits.
- `host.jobs.handle(name, handler)` runs background work; `host.jobs.enqueue(name, data)` and
  `host.jobs.schedule(name, cron, data)` start it. Jobs run at least once and
  are retried; one cut off by a crash runs again within about 10 seconds.
- `host.realtime.publish(audience, topic, data)` tells open tabs to reload something: one person,
  everyone who can read an item, or the workspace. Send ids, never content.
- `host.notifications.send({ userId, title, path, kind?, itemId?, link? })` notifies a person in
  the app, by push and by email, as their own settings say.
- `host.trail.record({ action, as, details })` writes the audit log.
- `host.search.provide(fn)` gives its own search results, for the person searching only; the app's
  palette lists them under the manifest's `search.title`, each opening its `path`.
  `host.search.rank(fn)` ranks core's.
- `host.cli.command(name, fn)` adds `audit component <id> <name>`; `host.seed(fn)` adds demo
  data: `fn(owner)` acts as the workspace's owner, and runs only while the component is enabled.

### Durable events

With `durable: true` a component does not miss an event:

- An event is queued together with the change that made it, for every installed component that
  subscribes to it. A component that is disabled, blocked, failing or being updated gets what it
  missed once it runs again. Nothing is queued while it is uninstalled, and purging drops the queue.
- Events about the same item arrive in the order they happened: a later one waits for the earlier
  one. Events about different items, or about no item, may arrive in any order.
- A handler that throws or takes too long is tried again after 1 second, then after twice as long
  each time, up to 10 minutes. After 20 tries (about 2 hours) the event waits for the owner, who
  sees its error and can start it again. Other items and other components go on meanwhile.
- When a server crashes in the middle of a delivery, it goes on within about 10 seconds, there or on
  another server.
- A component that starts to subscribe to `ProjectChanged` gets a `created` event for every
  project that already exists, without an `actorId`. Set up what it keeps per project there.

## Link to outside things

A component can turn addresses people write (an issue's URL) into cards. Declare the provider
and its address patterns in `contributes.links`, then:

```ts
host.links.provide("issue", {
  parse: (url) => {
    const [, repo, kind, number] = url.pathname.split("/")
    return kind === "issues" ? `${repo}#${number}` : null
  },
  resolve: async (keys, userId, signal) => {
    const answers = {}
    for (const key of keys) {
      answers[key] = (await canSee(userId, key, signal))
        ? { state: "visible", resource: key.split("#")[0], card: await cardFor(key) }
        : { state: "hidden" }
    }
    return answers
  },
})
```

- `parse` turns an address into the provider's own key, stable when the thing is renamed. It runs
  while a message is saved: no I/O.
- When a message, task, comment, doc or event is saved, the host records the address and the key.
  Nothing else is stored: not the title, not the state, not the labels. Installing or turning on
  the component picks up addresses written before, in the background.
- `resolve` answers for one person and many keys at once: `visible` with a card (`kind`, `title`,
  `subtitle`, `url`, `status` with a `tone`, `people`, `labels`, `fields`, `updatedAt`), `hidden`,
  or `connect` with a page where the person links their account. Answer `hidden` when unsure. A
  key it leaves out, an error, or passing 2 seconds makes the key hidden; the page never waits
  longer. Such a key, or a `hidden` answer with `maxAgeSeconds: 0`, stays hidden for that person
  for a minute before the provider is asked again.
- The card's own words, `kind`, the `status` label and `fields` labels, may each be a localized
  text (`{ en: "Issue", "pt-BR": "Questão" }`): the host keeps one card per key and shows every
  reader their language, in cards, the picker, notifications and history.
- `resolve` is asked only for keys written in something the person can read: a browser cannot
  make it answer a key it invented, and a key written nowhere looks exactly like one written only
  where the person cannot read. What a person is writing is previewed by its address (the host
  finds the key as a save would), and the picker shows `search`'s own cards.
- Each person may have each provider answer 200 keys (or picker searches) per 10 minutes; cached
  answers are free. Past that, their new keys stay hidden until the window moves on, so one person
  cannot spend the provider's allowance with the outside service for everyone.
- The host keeps a card per key, and whether a person may see a `resource` per person, each for
  `maxAgeSeconds` (60 by default). Call `host.links.invalidate(id, keys)` when things change (a
  webhook), and `host.links.invalidateViewer(userId, id, keys?)` when what someone may see changes
  (`"*"` for everyone). Only the tabs of people who resolved those keys in the last 30 minutes are
  told which keys to reload: for a changed thing, those who were shown its card; for a change of
  what someone may see, that person. Nobody else learns a key, an address or when it changed.
- Before a card is kept, its texts are cut and lose control characters and the marks that hide or
  reorder text; it never weighs more than 16 KB, the last people, labels or fields going first.
- `search` (optional) feeds the link picker.
- Avatars on cards load through the server, never from the outside host.
- A notification may name an outside thing: `link: { id, key }` with `{link}` in its title. Each
  recipient sees the card's title, or "a linked item".

## Settings and secrets

`host.settings.workspace`, `host.settings.user(userId)` and `host.settings.project(projectId)`
read the forms declared in `contributes.settings`: `get(key)` gives the stored value or the
default, `all()` every value. People change them through the app; `host.settings.onChange(fn)`
tells the component, on every server, which keys changed. Secret fields come back as their value
to the component, and never to a browser.

`host.secrets.get`, `set` and `delete` keep the component's own secrets (an API key), encrypted
under the server's key; `audit rotate-secret` re-encrypts them. `host.secrets.forUser(userId)`
keeps one person's secrets (their token for an outside service): encrypted for that person alone,
not handed out while they are deactivated, deleted when they are deleted.

## Offer a service

One component can offer functions to others. The provider declares `provides` and registers the
implementation with a versioned reference:

```ts
export const availability = serviceRef<Availability>("rooms.availability", "1.2.0")
host.services.provide(availability, { free: async (roomId, day) => … })
```

A consumer declares `requires` (or `optional`) with a version range and names the service only:

```ts
const rooms = host.services.require(serviceRef<Availability>("rooms.availability"))
await rooms.free(roomId, day)
```

Calls have a time limit of 10 seconds and reject with `code: "service_unavailable"` once the
provider stops. A consumer whose required provider is missing is _blocked_ and starts when it is
back; `host.services.optional(ref).current` is `undefined` while an optional one is missing.

### Extension points

Some services go the other way: one component owns a contract and many implement it, such as
the tools each component offers the assistant. The owner declares it in `provides` with its
version; each implementer declares `implements` with the range it was written for and registers
its functions:

```ts
// In the calendar: the assistant may list events and propose new ones.
const tools = extensionRef<AssistantToolProvider>("assistant.tools")
host.services.implement(tools, { list: async () => …, run: async (name, person, input) => … })
```

The owner asks for the running implementations whenever it needs them:

```ts
for (const { componentId, service } of host.services.implementations(tools)) {
  await service.list()
}
```

`host.services.implementations(ref)` lists those of running components whose range accepts the
owner's version; a component that stops drops out, and a call into it rejects with
`service_unavailable`. Calls have the same time limit as other services.

A person's handle passed in a service call, either way, arrives as the called component's own
handle for that person, from the same request or delegation: the callee acts as them through its
own host, which checks their rights at that moment, and the handle ends when the caller's would.
An assistant's handle (`person.assistant()`) stays the assistant's, with its shorter list, also
where the callee has no `assistant` permission of its own; a person's handle never becomes the
assistant's in a component without it. `host.self` and handles of a third component do not cross.

## Reach other servers

`host.net.fetch(url, init?)` sends a request under the address policy and needs the `network`
permission. It goes to https addresses that are public, connected to the address it checked, so a
second DNS answer cannot point it elsewhere. A host and port the operator lists for this component in
`COMPONENT_PRIVATE_HOSTS`, as `<component>=<host>:<port>` (a model server on the local network:
`assistant=ollama:11434`), may also be private and plain http; other ports of that host and other
components stay refused; a link-local address
(cloud metadata) is never reached. Redirects come back as they are: follow one with another call,
which is checked again. `init` takes the standard request fields only (`method`, `headers`, `body`,
`signal`); runtime options such as a Unix socket or a proxy are not passed on, and no proxy from
the environment is used. Each call has a time limit, from the lookup to the body's last byte (30
seconds, `timeoutMs` up to 5 minutes), and a size limit on the answer as the component reads it,
after decompression (10 MiB, `maxBytes` up to 100 MiB). It rejects with `code: "refused"` (not
https, credentials in the URL, a limit out of range), `"not_public"`, `"unresolved"`, `"timeout"`
or `"too_large"`; reading the body rejects with the last two as well.

`host.net.resolvePublic(hostname)` resolves a name and rejects when it points at a private
address, for a component that opens connections of its own (IMAP, SMTP). Connect to the address it
returns.

## Work as an assistant

An assistant reads more than any one person may, and answers each person only from what they
may read. Each of these needs a permission in `permissions`, which the owner sees before install.

- `host.items.text(itemIds)` (`content.read_all`) reads the indexed text of any items, core's
  (docs, tasks, comments, messages), features' and other components', private, restricted and
  deleted ones included, at most 200 per call. A thread's root comes with its replies. A doc
  comes with `sections` too: its text cut at its top-level headings, each with the heading's
  text and block id (`anchor`), so a passage can be named as `[[Doc#Heading]]`; the part before
  the first heading has the heading `""`. Nothing
  in it is filtered: before a person sees anything drawn from it, keep only what
  `host.items.readable(userId, itemIds)` returns for them; for its own tables,
  `host.items.readableSql(userId, column)` does the same inside a query.
- `host.items.scan({ after, limit })` (`content.read_all`) pages through every live item of a
  searchable type by id, 1 to 1,000 at a time: what an index of its own is built or rebuilt from.
  Only ids and types; read their text with `text`.
- `host.items.textFor(userId, itemIds)` (`content.read_all`) is `text` filtered by the host:
  only the items the person may read and that are not deleted, and of a thread only the replies
  they may read. Use it whenever the text goes into an answer for one person.
- `host.items.sharedWithReadersOf(itemId, itemIds)` (`content.read_all`) keeps the ids that every
  person who may read `itemId` may read too, at most 200: what a text posted where many read it
  (a summary in a channel, a comment on a doc) may draw on without showing anyone what they could
  not read.
- `ItemsIndexed` (`content.read_all`) tells it which items had their text derived again and why:
  `changed` (an edit), `reindex` (an admin rebuilt the search index) or `restored` (back from
  the bin), or that they are gone for good: `purged` (retention emptied them from the bin; delete
  what you kept of them). Subscribe with `durable: true` to keep an index of its own in step: a
  component that was stopped gets the purge once it runs again. One event gathers the items of
  one change, up to 500.
- `host.search.rank(fn)` gives core's search its own ranking (semantic, say); core fuses it with
  the text ranking.
- A route may stream its answer: return a `Response` whose body is a `ReadableStream`
  (`text/event-stream` for tokens). The stream ends with the request's hold on the person (see
  [Answer requests](#answer-requests)): pass the items the answer draws from to
  `endWhenUnreadable`, so it also ends when the person loses one of them. The client asks again
  under its new rights.
- `person.assistant()` (`assistant`) acts as the AI on the person's behalf, and the history and
  audit log show the change as the AI's, for that person. Text it read can steer it, so it has a
  shorter list than the person: it may create and update tasks, comments, docs, messages and the
  component's own items, move and link tasks, import and rename docs and send notifications; it
  may not grant or revoke access, give delegations, delete, edit messages or docs' content, or
  write audit entries (`host.trail.record`, `host.items.record`). Messages and comments it writes
  carry `assistedBy` (the component's id) wherever the app returns them and in the person's
  export, so readers see the assistant wrote them for that person. Anything beyond that list needs
  the person to do it themselves: a change the assistant prepared that rewrites what people wrote
  (`host.docs.edit`) is made through the person's own handle once they accepted it, never on its
  own.

## Sign people in

A component with `"phase": "boot"` and `contributes.signIn: true` is a sign-in provider: it proves
who someone is, and the app does everything after that (linking the identity to a person, limits
and lockout, uniform refusals, its own sessions and cookie, the audit trail). It loads before the
server listens and only from the server's bundled folder; an upload can neither be one nor
replace one. The official ones are `auth-better-auth`, `auth-password-api` and `auth-oidc`.

In `register`, `host.auth.provider(definition)` registers it once, under the component's id:

- `label`, `fields` (each `{ name, kind, label, help?, required? }`, kinds `text`, `url`,
  `boolean`, `secret`, `list`, `number`): the owner's settings, drawn by the host. `secret` values
  are stored sealed and never shown again; a save that leaves one empty keeps it.
- `configure(settings)` checks and normalises them, without I/O: `{ settings, issuer }`, or
  `{ problem: { field, message } }`. The issuer is part of every link: changing it (the base URL,
  the tenant) makes everyone new, so it is a switch.
- `describe(settings)`: the ways in (`{ kind: "credentials", resetUrl? }`,
  `{ kind: "redirect", label }`) and the second steps it may ask for.
- `signIn`, `secondFactor`, `redirect: { authorizationUrl, callback }`: each answers a step,
  `proven` with an identity (`issuer`, `subject` never the address, `email`, `emailVerified`,
  `name`, `mfaAt`, `sessionRef`), `second_factor` with a `state` and, when the provider knows
  whose password it was, its `subject`, `invalid` or `limited`. Core answers a `second_factor`
  like a wrong password when it would not sign that person in afterwards (no account or open
  invite here, a deactivated account, a link someone removed), so a right password tells nobody
  anything; without a `subject` it can go only by the address typed. Core
  keeps a second step's `state` in a sealed cookie of its own for 10 minutes, with the account
  whose password opened it, and counts wrong codes against that account; the host seals
  `sessionRef` before it is stored, so a token of another server can go in either.
- `reauthenticate`, `revalidate` (with `revalidateEverySeconds`), `endSession`, `listSubjects`
  and `checkConnection` (the owner's connection test: `{ name, ok, message }` steps) are optional.
- `signOutUrl(sessionRef, settings, returnTo)` is optional too: a page of the provider the browser
  goes to after signing out here, to end its session there as well (OpenID Connect's end-session
  page), or `null`. It is asked only when a browser signs itself out of a session of the active
  provider; `POST /api/auth/sign-out` answers it as `{ location }`. `returnTo` is the app's
  `/sign-in`.

Every call is time limited (20 seconds). One that throws or passes the limit means the provider
is unavailable: sign-in answers 503 and sessions keep working until they must be confirmed again.
A refusal is a value, never a throw. Thrown messages go to the server log: keep passwords and
tokens out of them. The `request` a call gets has the browser's `ip`, `userAgent`, `platform`
(`Sec-CH-UA-Platform`) and `cookie(name)`, which never gives out the app's own cookies.

`host.auth.fetch(url, init?)` reaches the URLs the owner configured through the client every
provider uses: the address is checked and pinned, redirects are refused, an answer is limited to
10 seconds and 1 MiB, private addresses need `AUTH_ALLOW_PRIVATE_URLS=true` and link-local ones
never pass. It rejects with a `code` (`unresolved`, `private`, `plain_http`, `redirect`,
`timeout`, …) a connection test can explain; an HTTP error status is an answer. An answer says
whether it came from a `private` address. Pass `publicOnly: true` for an address a server on the
open network named (an issuer's endpoints, when the issuer's own answer was not `private`): it
refuses private addresses even where the setting allows them.

While a provider signs people in, its component cannot be disabled, uninstalled or purged. Its
updates are stored at once and take effect at the next start, migrations included.
