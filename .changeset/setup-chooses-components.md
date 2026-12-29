---
"@audit/server": major
"@audit/component-sdk": minor
---

A new workspace starts with only what its owner chooses. The setup page lists the official components that come with the server (calendar, assistant, graph), in the browser's language, with what each is for and the permissions it asks for. The chosen ones are installed and started together with the workspace: if one fails, or the workspace cannot be made, none of them stays and no workspace is made, and the page says which one failed. Sign-in providers are not offered at setup. Choosing none gives a minimal workspace.

Nothing of a component nobody chose is left in the database: a server that starts on a database nobody has set up removes what earlier versions made for the calendar, the assistant and the graph. It never removes anything once there is a workspace, a person or an installed package, or when any of those tables holds a row. A setup whose server stopped part way is undone at the next start, or by `audit create-owner`, which waits for a setup running on a server and otherwise sets up as the page does with no component chosen. The audit entries of the components turned on at setup are written with the workspace, in the same step.

An upgraded workspace keeps what it had: the components it was using stay on, the others installed and off.

What changes:

- `GET /api/setup/components` lists what the setup offers, until the workspace exists; `POST /api/setup` takes the chosen ids in `components`.
- `GET /api/admin/components/official` lists the official components for the owner, with their state. Installing one later works as for any bundled package.
- A component installed later from the store owns its feature's items as an adopted one does: disabling the calendar hides its events, purging it deletes them.
- A component that was purged no longer comes back, installed and off, at the next start.
- `GET /api/components` gives each component's `availability`: what it tells the interface for the person, such as whether there is AI.

For component authors: `host.http.availability(handler)` answers that `availability` (any JSON, cut off after 2 seconds). In tests, `startTestServer({ enable })` and `server.enable(id)` install an official component from the bundled folder when the workspace does not have it.
