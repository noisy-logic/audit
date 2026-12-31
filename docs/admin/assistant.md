# AI assistant

The AI assistant is an official component that comes with the server, in its bundled components
folder (`COMPONENTS_DIR`). The workspace **owner** turns it on and off under
**Admin → Components** (see [Components](components.md)). Who holds **Configure AI**
(`assistant:configure`: owners and admins) sets it up. What people see is in the
[user guide](../user/assistant.md).

## Turning it on

- **A new workspace** has it only if the owner chose it at setup. Later, install it from the
  official components under **Admin → Components**; it asks for your password again. AI then stays
  off until it is configured below.
- **An upgraded workspace** has it on if AI was on there with a default provider. Otherwise it is
  installed and off.

## Configuring it

Under **Admin → Components → Assistant** (`/admin/x/assistant`). This page stays for those who
hold **Configure AI** while AI does not work yet; nobody else sees anything of AI until it is on
for the workspace, a default provider is chosen and their role is allowed. Once that holds, the
assistant appears on the pages people have open, without a reload, and it goes the same way when
you turn it off or remove the default provider. People can still turn it off for themselves under
**Settings → Components → Assistant**. Nothing is sent to a provider until someone asks the
assistant something, or you connect, change or test a provider.

To start: choose the provider, paste its API key and press **Connect**. The server reads the models
the provider lists for your key, tries one the way a conversation would, and turns AI on with it;
**Start chatting** opens the assistant.

- **Settings**: turn AI on for the workspace, choose the default provider and the embedding
  provider, the roles allowed to use it (default `owner`, `admin`, `member`; guests are excluded),
  each feature, an optional monthly token budget and how long idle conversations are kept (1–3650
  days, default 90). **Generated answers** (on by default) lets answers include tables, charts,
  figures and buttons; turned off, every answer is text for everyone. Switches, pickers and roles
  apply as soon as you change them; the budget and the retention keep a **Save** of their own, in
  the **Budget** card.
- **Providers**: add, edit, delete and test providers (`openai`, `anthropic`, `google`,
  `openrouter`, `openai_compatible`). Each shows its **model**, picked from the provider's own list;
  a picked one is tried and applies at once. Only a server that lists no models asks you to type
  one. **Test** reads the list again and tries the model with the assistant's tools, so
  **Works** means that chatting works. A key the provider refuses is not saved. An **embedding
  model**, for search by meaning, is chosen under **Edit**. A key is sealed as the assistant's secret; only its last four
  characters are shown. Moving a provider to another address needs its key again. A failed test
  shows the kind of refusal and its HTTP status, never what the provider answered.
- **Usage**: calls and tokens of a month, by feature, person and provider.
- **Reembed**: drops the passages, then reads and embeds every item again with the current
  embedding provider, in the background. The same from a shell: `audit component assistant reembed`.

### A model server on your own network

The assistant reaches public `https` providers only. To use a model server on your own network
(Ollama, vLLM, a proxy), list its host and port for the assistant in `COMPONENT_PRIVATE_HOSTS`, such
as `assistant=ollama:11434`, and restart; plain `http` is then allowed to that host and port only.
Connecting a provider at a private address that is not listed is refused with the value to add
(`assistant=<host>:<port>`), and the test of one listed no more says the same. Until then, people asking
the assistant read "The assistant cannot reach its provider. An admin can check it in Admin,
Assistant."
`AI_ALLOW_PRIVATE_BASE_URL` is no longer read: a server that still has it set says so at start.

### Passages waiting for their vector

Search by meaning uses a vector for each passage of an item. When the server rebuilds its search
text (at the first start after an upgrade, or **Reindex search**), the assistant follows it without
asking a provider, so a passage whose text changed waits for its vector until its item changes
again or you **Reembed**. Search by words finds it meanwhile; search by meaning does not. You learn
of it two ways:

- the server log says `… passage(s) changed when the search text was rebuilt and wait for their
  vector`;
- **Reembed** shows how many passages wait (`waiting` in `GET /api/components/assistant/admin/reembed`)
  while semantic search has an embedding provider.

Reembed once after the upgrade if you use semantic search; it calls the embedding provider for
every item.

## Turning it off

**Disable** stops it for everyone and keeps everything: its pages, routes, background work and
schedules stop, nobody sees AI, and no provider is asked anything. Core's search works without it.
**Enable** brings it back as it was. Starting the server with `COMPONENTS=false` has the same effect
while it runs.

## Uninstalling and purging

**Uninstall** removes its code, as **Disable** does, and keeps its data; installing the bundled
package again finds every conversation and key.

**Purge**, after uninstalling, deletes for good:

- every conversation and message, proposal, setting, preference, usage row and passage;
- the providers and their keys;
- the weekly digests and doc upkeep, with the delegations people gave them;
- its notifications (proposals, digests that stopped) and everyone's settings for them;
- the **Configure AI** permission, also in custom roles;
- its database schema, `component_assistant`.

Messages and comments the assistant wrote for people stay, marked as the assistant's. Type
`assistant` to confirm. At the next start the server installs the bundled assistant again, empty
and off.

## People's data

A person's conversations, proposals, preferences, doc upkeep and the digests they turned on are in
their own export and are deleted with them, also while the assistant is off or uninstalled. Usage
rows stay, for the monthly budgets.

## Upgrading from a version with the built-in assistant

Up to version 2.1 the assistant was part of the server. Upgrading moves it into the component once,
without changing any data and without asking any provider anything:

1. The database migration moves the assistant's tables into `component_assistant` with every row,
   id and grant: conversations, messages, proposals, settings, preferences, usage, providers and
   passages. Proposal notifications and their settings become the assistant's.
2. At start, before the server answers requests, it installs the bundled package and turns it on
   where AI was on. Each provider key is sealed again as the assistant's secret, never written in
   the clear; a key that no longer opens (another `AUDIT_SECRET_KEY`) leaves its provider without
   one, for you to enter again. The audit log records `component.adopted`, by the system.
3. Each project's weekly digest moves with the delegation of the person who turned it on and keeps
   posting in the project's channel. One whose project has no public channel any more stops, and
   that person gets a notification saying why.

What changes for people:

- **Doc upkeep** is now each person's to turn on, in their assistant settings; nobody has it on
  after the upgrade. Suggestions made before stay in their docs as the assistant's comments, and
  are never suggested again; they can no longer be accepted as edits.
- The API moves from `/api/ai/…` and `/api/admin/ai/…` to `/api/components/assistant/…`.

What you do:

- **Stop every running server before you upgrade**, as for any release that moves data.
- If a provider runs on your own network, set `COMPONENT_PRIVATE_HOSTS` (above) and remove
  `AI_ALLOW_PRIVATE_BASE_URL`; until then the assistant cannot reach it.
- If you use semantic search, **Reembed** once the server runs.
- Re-enter the key of a provider whose test fails after the upgrade.
