# Graph

The graph is an official component that comes with the server, in its bundled components folder
(`COMPONENTS_DIR`). It is managed like any component, by the workspace **owner** under
**Admin → Components** (see [Components](components.md)). What people see is in the
[user guide](../user/graph.md).

## Turning it on

- **A new workspace** has it only if the owner chose it at setup. Later, install it from the
  official components under **Admin → Components**; it asks for your password again.
- **An upgraded workspace** has it on, as the graph was part of every workspace before.

It asks for two permissions: reading members (people are nodes) and reading content (items, links
and tags, each person only what they may read). It changes nothing of the workspace's content.
There is nothing to configure: each person chooses their own defaults in their settings.

## Turning it off

**Disable** stops the graph for everyone: its page, each project's **Graph**, the **Graph** tab of the
docs' side pane, its routes and its saved layouts answer as if
it did not exist, and the old addresses `/graph` and `/p/<project>/graph` stop leading to it. Links,
backlinks and unlinked mentions are part of docs and stay. **Enable** brings it back with every
layout. Starting the server with `COMPONENTS=false` (safe mode) has the same effect while it runs.

## Uninstalling and purging

**Uninstall** removes its code and keeps the saved layouts; installing the bundled package again
finds them. **Purge**, after uninstalling, deletes every person's saved layouts and their settings
for the graph, and nothing else: docs, links and tags are core's. The next start installs the
bundled package again, off and empty.
