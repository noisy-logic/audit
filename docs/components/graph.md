# An official component: Graph

The graph in `components/graph` draws how items link to each other. It was part of the server
until it moved out, and it is the smallest of the official components that took over a built-in
feature: it owns no item type and keeps no copy of core's links. Everything it shows it reads
through the [server API](server-api.md) for the person asking, at that moment, so it can never
show more than they may read now.

## The folder

```text
components/graph/
  audit-component.json    the manifest
  migrations/0001_graph.sql
  src/
    server.ts             the package's server entry: defineComponent(createGraphServer())
    component.ts          its routes, the person's defaults and the old pages' addresses
    graph.ts              the graph: a neighbourhood, a project's or the workspace's
    query.ts              a graph's address, checked
    layouts.ts            saved layouts
    http.ts               answers and errors
    web/                  its browser logic, without any interface framework
  bench/graph.ts          the graph over 100,000 links, timed
  test/                   tests on a real server, and the browser modules'
```

## The manifest

- `permissions`: `members.read` (people are nodes) and `content.read` (it reads items, links and
  tags as people may see them). It writes nothing of core's.
- `contributes.settings.user`: each person's defaults: how far a doc's graph reaches (`depth`, its
  own links or links of links) and whether people and tags show (`people`, `tags`). The host draws
  and stores the form.
- `contributes.aliases`: `/graph` and `/p/:slug/graph`, the built-in graph's pages, which now lead
  to `/x/graph/` with the filters they named.
- `contributes.personalData`: a person's layouts are exported with them and deleted with them.

## How it reads core

The graph is built from five calls, each answering only what the person may read, each item
counted nowhere when they may not:

- `host.items.types()`: the item types registered now. Core's `doc`, `task`, `user`, `channel`,
  `file` and `folder` are nodes, and so is every linkable item of a component that runs (the calendar's
  `event`); a type of a component that is off is unknown, and asking for it is refused.
- `host.items.list(userId, { types, projectId?, under?, tag?, updatedFrom?, updatedTo?, limit })`:
  the items a workspace's or project's graph starts from, most recently changed first, a page at a
  time. `under` is a folder, `tag` keeps sub-tags too. A `next` cursor means more matched: the
  graph says `truncated`.
- `host.items.describe(userId, ids)`: the neighbours of those items, with where each opens and,
  for an event, its day.
- `host.references.page(userId, { itemIds, among?, after?, limit? })`: every link from or to
  those items whose both ends the person may read, 50,000 a page, which a neighbourhood walks
  along; with `among: true`, the links between the graph's own nodes, its edges. 100,000 links
  take two calls, the second starting where the first stopped.
- `host.tags.of(userId, ids)` and `host.tags.items(userId, paths, limit)`: an item's tags, and the
  items carrying a tag, which a neighbourhood walks through.

A neighbourhood walks through readable items only, so a hidden doc never joins two readable ones,
and a root, project or folder the person may not read answers the same 404 as one that does not
exist.

## Its routes

Under `/api/components/graph`, for signed-in members; a refusal is
`{ "error": { "code", "message", "field"? } }`:

| Method   | Path                 | What it does                                                   |
| -------- | -------------------- | -------------------------------------------------------------- |
| `GET`    | `/graph`             | The graph (below)                                              |
| `GET`    | `/types`             | The node types known now, and the person's defaults            |
| `GET`    | `/layouts?projectId` | The person's layouts of a project's graph, or the workspace's  |
| `POST`   | `/layouts`           | A new layout: `{ projectId?, name, filters, positions }`       |
| `GET`    | `/layouts/:layoutId` | One layout, with the positions of what the person may read now |
| `PUT`    | `/layouts/:layoutId` | Change its `name`, `filters` or `positions`                    |
| `DELETE` | `/layouts/:layoutId` | Delete it                                                      |

`GET /graph` takes `root` (a doc's neighbourhood, `depth` 1 or 2) or `projectId` (a project's
graph; neither: the workspace's), `types` (comma-separated node types, `tag` among them), `tag`,
`folder`, `from` and `to` (days, `YYYY-MM-DD`, inclusive) and `limit` (1 to 5,000, 2,000 when not
given). What it leaves out comes from the person's settings: the docs, tasks and components' items
it starts from, the folders and files they link to, and people and tags unless the person turned
them off. A node's `href` names its project by the project's address (`/p/engineering/t/34`) only
for someone who may see that project; anyone else gets an address by id. It answers:

```json
{
  "nodes": [
    {
      "id": "…",
      "type": "doc",
      "title": "Plan",
      "href": "…",
      "projectId": null,
      "depth": 0
    },
    {
      "id": "…",
      "type": "event",
      "title": "Review",
      "href": "…",
      "projectId": null,
      "startsAt": "2099-03-01T09:00:00.000Z"
    },
    { "id": "tag:area/ops", "type": "tag", "title": "area/ops" }
  ],
  "edges": [{ "source": "…", "target": "tag:area/ops", "kind": "tag" }],
  "truncated": false
}
```

A layout's `filters` are the graph's address without `projectId` and `limit`, as text; its
`positions` map node ids (an item's id or `tag:<path>`) to `[x, y]`, at most 5,000. Positions of
what the person may not read are dropped when it is saved and never given back. Saving, changing
or deleting one tells the person's open tabs on the topic `layouts` (`{ layoutId }`).

## The browser half

`src/web` is plain TypeScript the graph's page builds on: `canvas.ts` draws a graph with Sigma
and Graphology, laid out by ForceAtlas2 in a worker (`layout.worker.ts`, `layout-protocol.ts`,
`layout-gate.ts`), with keyboard moves between nodes (`nav.ts`); `api.ts` calls the routes above
through a `GraphHost` the interface gives it; `i18n.ts` has its words in English, Spanish and
Brazilian Portuguese.

## Taking over a built-in feature

The built-in graph kept nothing of its own, so the core migration that retired it only made the
schema `component_graph` with an empty `layouts` table, exactly as `0001_graph.sql` makes it. A
code step at start installed the package, recorded that migration as applied and turned the graph
on where a workspace existed. A database nobody had set up drops that schema at start, and has
the graph only once the owner chooses it at setup or later. `bun run test:upgrade`
checks that a fresh and an upgraded schema are the same.

## Its tests

- `test/graph.test.ts` starts a real server with the built package: neighbourhoods, filters,
  caps, other components' items, settings, layouts and what a person may not read.
- `test/lifecycle.test.ts`: on and off, uninstall and install, safe mode, purge, a crash between
  the migration and the adoption, and two servers starting at once.
- `test/web` tests the browser modules.
- `bun run --cwd components/graph bench` times the graph over 100,000 links.
