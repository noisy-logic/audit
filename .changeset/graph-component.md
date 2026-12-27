---
"@audit/server": major
---

The graph is now a component that comes with the server, instead of a part of it. The owner turns it on and off under **Admin → Components**, like the calendar and the assistant. It was the last feature built into the server: a new workspace now starts with none of them on.

**Stop every running server before you upgrade.**

An upgraded workspace keeps the graph on, and nothing is lost: the graph kept no data of its own, and the links, backlinks, tags and unlinked mentions it draws are part of docs and stay there. A new workspace has it when its owner chooses it.

What changes:

- The graph shows the items of other components the workspace runs, such as calendar events, and the folders and files docs link to, and only what each person may read: nothing hidden is drawn or counted. A node opens at its project's address only for someone who may see that project.
- Each person can save layouts of a graph (its filters and where each dot is), and choose in their settings how far a doc's graph reaches and whether people and tags are drawn.
- Scripts using the API must change address: `GET /api/graph` is now `GET /api/components/graph/graph`, and a node says where it opens (`href`) and its `projectId` instead of carrying the item's reference. Unlinked mentions stay at `/api/docs/<id>/unlinked-mentions`.
- Disabling or purging the graph removes its page and saved layouts only; purging deletes nothing of docs.

For component authors: `host.items.types`, `host.items.list`, `host.items.describe`, `host.references.page` and `host.tags.items` read many items and links at once as a person may see them, a page at a time (100,000 links of 5,000 items in two calls, or only the links among them with `among: true`); see `docs/components/server-api.md`. Code that only existed for built-in features is gone: a component contributes through the public API alone.
