# An official component: Assistant

The AI assistant in `components/assistant` is a component written on the same public API as yours.
It was part of the server until version 3.0, so it also shows what it takes for a component to
reach model providers, act for people while they are away, rank core's search and take over data
the server kept for it. What people see is in the [user guide](../user/assistant.md); what the
owner manages is in the [admin guide](../admin/assistant.md).

## The folder

```text
components/assistant/
  audit-component.json    the manifest
  migrations/             0001_assistant.sql, 0002_personal_switch.sql (each person's AI switch),
                          0003_provider_models.sql (the models a provider listed)
  src/
    server.ts             the package's server entry
    component.ts          register: routes, tools, index, jobs, export
    routes.ts             its routes
    access.ts             whether there is AI for a person, budgets, usage
    config.ts             settings, providers (keys are secrets), preferences
    connect.ts            connecting a provider with its key: its models, the one to use, the test
    models.ts             the providers' models, through host.net.fetch
    chat.ts, actions.ts   turns of a conversation, one-shot actions
    proposals.ts          changes the person accepts first
    toolbox.ts, tools.ts  its tools and those other components offer (assistant.tools)
    retrieval.ts          passages of core's items, search by meaning and by words
    digests.ts, upkeep.ts weekly digests and doc upkeep, through a delegation
    web.tsx               the web entry: availability and the places, each loaded when it shows
    web/                  the panel, answers, generated blocks, proposals, settings, words
    style.css             its stylesheet, on the app's tokens
  test/                   tests on the test host and on a real server; test/web for the blocks
```

## The manifest

- `permissions`: `members.read`, `content.read`, `content.write`, `content.read_all` (to keep
  passages of every item, each read again as the person before it is used), `assistant` (to write
  as `person.assistant()`), `network` (the providers) and `notifications`.
- `provides`: `assistant.tools` `1.0.0`, the extension point other components implement.
- `contributes.permissions`: `configure` (`assistant:configure`), held by owners and admins.
- `contributes.notifications`: `proposal` (a change waits for the person) and `digest` (a weekly
  digest stopped, with the reason).
- `contributes.ranker`: it ranks core's search by meaning while semantic search is on.
- `contributes.events`: `ItemsIndexed`, `TaskChanged` and `MessageChanged` as durable events (the
  index and doc upkeep), `MembersChanged` and `RolesChanged` (who may use AI changed).
- `contributes.jobs`: `embed`, `reembed`, `retention` (daily), `proposal_expire` (hourly), `digest`
  (Mondays 09:00 UTC) and `doc_upkeep`.
- `contributes.cli`: `reembed`, run as `audit component assistant reembed`.
- `contributes.panels`: `chat`, the assistant's panel, with a toggle in the top bar.
- `contributes.commands` and `shortcuts`: `ask` (**Ask the assistant**, Mod+Shift+L) toggles it.
- `contributes.pages`: `/proposals` and `/proposals/:id`, the changes waiting for the person.
- `contributes.settings.panels`: `workspace` (providers, roles, features, budget, usage, reembed),
  `user` (the person's own switch, generated answers, doc upkeep, changes without review) and
  `project` (the weekly digest).
- `contributes.personalData`: conversations (with their messages), proposals, preferences, doc
  upkeep and the digests a person turned on. They are exported with the person and deleted with
  them, also while the assistant is off.

## Routes

All under `/api/components/assistant`; each answers 404 while the component is off.

| Route                                                                                    | What                                                       |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `GET /availability` (live topic `availability`)                                          | Whether there is AI for the person, and which features     |
| `GET`, `PATCH /preferences`                                                              | Use AI, generated answers, tools allowed without asking    |
| `GET`, `POST /conversations`, `GET`, `DELETE /conversations/:id` (topic `conversations`) | The person's conversations                                 |
| `POST /conversations/:id/messages`                                                       | One turn, streamed as server-sent events                   |
| `POST /conversations/:id/messages/:messageId/retry`                                      | The last question answered again, in place of its answer   |
| `POST /actions`                                                                          | One-shot actions of the editor, chat and board             |
| `GET`, `PUT /upkeep`                                                                     | The person's doc upkeep, `{ enabled }`                     |
| `GET`, `PUT /projects/:projectId/digest`                                                 | A project's weekly digest, `{ enabled, channelId? }`       |
| `GET /proposals`, `POST /proposals/:id/accept`, `/reject` (topic `proposals`)            | Changes waiting for the person                             |
| `GET`, `PUT /admin/settings`                                                             | The workspace's switch, providers, roles, features, limits |
| `GET`, `POST /admin/providers`, `PATCH`, `DELETE /admin/providers/:id`, `POST …/test`    | Providers and their connection test                        |
| `GET /admin/usage?month=YYYY-MM`                                                         | Calls and tokens by feature, person and provider           |
| `GET`, `POST /admin/reembed`                                                             | Embedding everything again, and how many passages wait     |

The `/admin` routes need `assistant:configure`.

The live topics reach the person's own windows: `availability` when AI came or went for them,
`conversations` (`{ conversationId, deleted? }`) when a conversation was made, answered or deleted,
and `proposals` when one was decided.

## The web half

`available` answers from `GET /availability`, and again on each `availability` event: `true` while
AI is there for the person, `"settings"` when they turned it off themselves (only their own
settings stay, with the switch), `false` otherwise (only the workspace settings stay, for those who
configure it). Nothing of the assistant shows on any other page, in the palette or by its
shortcut, and nothing calls a provider until the person sends a question or an admin tests a
provider. `e2e/ai-availability.e2e.ts` walks every page in each of the three states.

The entry module is under 1 KB. Every place (`panels.chat`, the settings panels, the proposals
page) downloads its code and the words of the reader's language when it first shows, never the
other languages (`web/words.ts`). An answer with generated blocks loads the block renderer; its
check reads programs against the library's JSON Schema, stored in `@audit/genui/schema.gen.ts`
(`bun run --cwd packages/genui schema` writes it from `library.ts`; a test fails while they
differ), so the web never loads the library's zod schemas. The same parser and rules as the
server's decide what renders.

The panel keeps the conversation for the whole visit (`web/store.ts`): it may close or move beside
or over the page while an answer streams. Its log follows the end only while the reader is there;
turns off screen are skipped by layout (`content-visibility`), so a conversation of hundreds of
answers stays as fast as a short one (`e2e/ai-panel.e2e.ts` measures both in the same run).

## Its actions

`contributes.actions` declares its one-shot actions, all with the `sparkles` icon, each shown only
while `/availability` has its feature on (`shown`), so they come and go live with the workspace's
switch, the feature's and the person's own:

- `rewrite`, `shorten`, `fix_grammar`, `translate`, `summarize` on `selection` and `text`
  (feature `editor`): one `POST /actions` with the text, shown with `field.offer`; a summary
  without Replace.
- `link_mentions` on `doc` (`editor`), `summarize_chat` on `channel` and `composer` (`chat`),
  `summarize_column` and `triage` on `column`, `break_down` on `task` (`board`): answered in the
  panel as the first turn of a new conversation, with the proposals they made. Retry runs the
  action again.
- `draft_reply` on `composer` (`chat`): the reply goes into the message field, never sent.
- `agenda` and `meeting_prep` on `event`, `summarize_week` on `calendar` (`assistant`): asked in
  the panel as the person's own question. The assistant knows no calendar: it reads one through
  the tools a calendar offers on `assistant.tools`.
- `continue_writing` and `extract_tasks` on `doc` (`assistant`): asked in the panel the same way,
  the doc as the turn's context; the addition comes as a doc edit to approve, the action items as
  tasks to approve.

Their code loads when one is picked; none asks the provider anything before.

## Reaching a provider

Every model call goes through `host.net.fetch`: https to public addresses, or a model server on the
own network only where the operator lists it for the assistant in `COMPONENT_PRIVATE_HOSTS`, such
as `assistant=ollama:11434` (plain http is then allowed to that host and port only). A provider's
key is a component secret, `provider.<id>`, sealed for the assistant; its tables keep only the last
four characters. Moving a provider to another address needs its key again.

`POST /admin/providers` needs a `kind` and, but for some own servers, an `apiKey` (and the
`baseUrl` of an `openai_compatible` one). The server reads the provider's own list of models and
keeps it with the provider (`models`), picks a chat model unless `chatModel` names one, and tries it
as a conversation calls it: streamed, with every tool on offer. The first provider that works
becomes the default one and turns AI on. A key the provider refuses answers 400 `key_refused`, a
server without a list 400 `model_needed`, one that cannot be reached 400 `not_connected`; none of
them stores anything, unless `chatModel` names a model: then it is kept, marked as failing. A change of the key, the address
or the model is tried the same way, and `POST …/test` reads the list again.

Tools are never sent as strict ones: a tool's JSON Schema may have optional fields, which
providers refuse in strict mode. A provider's refusal
is reported by its kind and HTTP status, never by the body it answered.

## Offering it tools: `assistant.tools`

A component declares `"implements": { "assistant.tools": "^1.0.0" }` and registers its tools with
`host.services.implement`. The types are in `components/assistant/src/tools.ts`; import them with
`import type` and make your own reference, `extensionRef<AssistantToolProvider>("assistant.tools")`.

- `tools()` lists the tools: a name, a description for the model, a JSON Schema of the input and a
  mode. Asked on every turn; answer from memory.
- `run(name, person, input)` runs a tool as the person who asked. A `read` tool answers with what it
  read and every item it drew from; the answer is kept only while the person may read all of them.
  A `propose` tool changes nothing and answers with a proposal (a summary, fields, an optional
  diff and the items it touches).
- `apply(name, person, input)` makes a proposal the person accepted, as `person.assistant()`, or
  as the person for a tool `acceptedAs: "person"`.
- `autoApprovable: true` marks a low-risk change a person may let the assistant make without
  asking.

The assistant's own side, `assistant.tools` through `host.services.optional`, answers
`available(userId)`: show your AI entry points only when it says so. The calendar is the example:
it offers `list_calendars`, `list_events`, `get_event` (one event with its people, what it is
scheduled for and its description) and `create_event` (a proposal).

## Acting while the person is away

Weekly digests and doc upkeep run as the person who turned them on, through a delegation they gave
(`host.delegations`). Each run checks the delegation and the person's rights again; when one is
gone, a digest stops and its person gets a `digest` notification saying why, and upkeep stops.
Revoking the delegation stops it the same way.

- **Digests** post in the channel the person chose (by default the project's), as
  `person.assistant()`, so the message is marked as the assistant's. They hold only tasks every
  reader of the channel may read; a week where none of those changed posts nothing.
- **Doc upkeep** is each person's to turn on. It reviews a doc for the person who answers for it
  when a task or message the doc links to changed, at most once a minute. A suggestion shows as
  the assistant's comment on the quoted passage; one inside a single paragraph is also a proposal
  to edit that paragraph. A passage is suggested once.

## The index

The assistant keeps passages of core's items (docs cut at their headings) in its `embeddings`
table, kept in step by `ItemsIndexed`. A passage keeps its text even without an embedding model,
so search by words works; with one, it gets a vector.

When core rebuilds its derived text (at the first start after an upgrade, or an admin's
**Reindex search**), the passages follow it without asking a provider. A passage whose text changed
then waits for its vector until its item changes again or an admin embeds everything again, and
search by meaning misses it meanwhile. The server log says how many passages wait, and
`GET /admin/reembed` counts them (`waiting`).

## Taking over the built-in assistant

The core migration moved the built-in assistant's tables into `component_assistant` as they were,
which is what `0001_assistant.sql` makes for a new install. At the first start the server adopts the
bundled package (`component.adopted` in the [admin guide](../admin/components.md)) and runs the one step SQL cannot do: it seals each
provider key again as the assistant's secret, without the key ever being written in the clear, and
gives each digest the delegation of the person who turned it on. The upgrade test
(`scripts/upgrade-fixture/assistant.ts`) compares every row with what v2.1.0 kept.
