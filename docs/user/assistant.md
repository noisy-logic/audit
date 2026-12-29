# AI assistant

The assistant is a component that comes with the server: the owner turns it on, and an admin then
enables AI and turns on features one by one (see the [admin guide](../admin/assistant.md)). A user
can use AI only if their workspace role is in the allowed roles (default: owner, admin, member;
guests are excluded) and a default provider is configured. Its conversations are at
`/x/assistant/`, and your own settings at `/x/assistant/settings`.

When AI is enabled, text needed for each request is sent to the provider the admin configured. See
[security model](/security#ai-data-handling).

## Assistant panel

The panel holds conversations (50 per page). The assistant answers in your language and can look up
information through read tools:

- search the workspace (documents are searched section by section, cut at headings; answers cite
  the section they used as a `[[Doc#Heading]]` link that opens at that heading)
- list your tasks, get a task, get a document
- say who you are

Read tools return only what you could see yourself. If you later lose access to an item a past
result was about, that result is hidden in the conversation and is no longer sent to the model.

Each reply can use up to six model steps.

## Generated answers

Where structure helps more than prose, an answer can include **generated blocks**: tables, bar,
line and share charts, key figures, badges, progress, tabs, collapsible sections, callouts, live
links to tasks, docs, projects, people and events, and buttons or short forms. The rest of the
answer stays Markdown, and the assistant is told to prefer plain text for short answers.

- Text inside a block (cells, list items, callouts, chart captions) is Markdown too: wikilinks,
  mentions and citations are the same live links, with the same hover previews and access checks.
  A link to something you cannot see shows as **Restricted item**.
- Charts are drawn in the page and have a text description and a **Show the data** table.
- A button only ever does one of three things: send a question as **your own message**, shown in the
  conversation (hover or focus it to see the message first; a form adds your answers), open a link
  (other sites open in a new tab and show their address), or copy text. Nothing is sent until you
  click, and creating or changing things still goes through proposals.
- Blocks never contain images, and anything a block cannot show safely (an unknown component, a
  disallowed action or link, a very large program) is shown as text instead.
- **Copy answer** and **Insert** always give the text version: plain Markdown with the same
  information and the same wikilinks, so a pasted or inserted answer keeps its references and
  backlinks. Exports and the history sent back to the model use the same text version.

Generated answers are on by default. Turn them off for yourself in your assistant settings; your
answers, including earlier ones, are then shown as text and the instructions for blocks are no
longer sent to the provider. When an admin turns them off for the workspace, the switch is disabled
and says why.

Summaries (document, channel, column, week and meeting prep) can include blocks too. Rewrites,
grammar fixes, translations, drafted replies and anything the assistant writes into a document,
task, event or message are always plain Markdown, and channel messages never contain blocks.

## Changes need your approval

Write tools never change data directly. They create a **proposal**:

- create or update a task, move a task, assign a task
- create a document, propose a document edit
- link entities, draft a message

Proposals appear as pending. Approve to run the change with your permissions, or reject it.
Proposals expire after 24 hours. You receive an inbox notification when a proposal is created.

Two tools can be approved automatically if you turn them on in your assistant settings
(**Changes without review**): `link_entities` and `draft_message`. All other tools always need your approval.

## Links the assistant writes

The assistant writes its replies, task descriptions, messages and document edits in the
[Markdown dialect](./markdown.md), linking items as `[[Doc title]]`, `[[Doc title#Heading]]`,
`[[engineering/Doc title]]`, `[[@Person]]` or `[[~channel]]`, and a task by its ref written plain
(`engineering#142`). The server resolves each name among what you can see (docs: same folder
first, then the project, then the workspace), so a link always points at a real item. A name that
matches nothing you can see, or several equally close items, stays an unresolved link, and a ref
to a task you cannot see stays text; an id the model wrote itself is kept only when you can see
that item. Search results it cites name a task by its ref too. Approving a
document edit checks the links again with your permissions.

## One-shot actions

- **Docs**: rewrite, summarize, translate, fix grammar. Output is text you can copy. **Link unlinked
  mentions** finds other docs you can see and edit that name the doc (its title or an alias) in
  plain text, lets the model drop the ones that mean something else, and proposes each remaining
  one as a link. Approving a proposal links the first mention in that doc, exactly as the doc's
  unlinked-mentions section does, and checks that you may still edit it. Docs you cannot see are
  never read or sent to the model.
- **Chat**: summarize a channel (last 40 messages); draft a reply, which is placed in the composer
  without sending.
- **Board**: backlog triage (suggested moves as proposals), summarize a column, break down a task
  into subtasks.

## Digest

Someone who may change a project's settings can turn on its weekly digest, and choose one of the
project's channels for it (by default the project's own). It is posted on Monday at 09:00 UTC,
covering the last seven days, written by the assistant for that person and marked as the
assistant's. It holds only tasks every reader of the channel may read; a week where none of them
changed posts nothing.

Turning it on gives the assistant a delegation to post for you, listed with your other
delegations. The digest stops, and you get a notification saying why, when you revoke that
delegation, lose the right to change the project's settings or to read the channel, or the channel
is gone.

## Doc upkeep

Doc upkeep is yours to turn on, in your assistant settings; it is off until you do. While it is
on, when a task or message one of your docs links to changes, the assistant reviews that doc (once
things are quiet for a minute) and suggests fixes to text that no longer matches. Your docs are
those you edited last, or own when nobody edited them since. Each suggestion shows as the
assistant's comment on the quoted passage; one inside a single paragraph also reaches you as a
proposal, and accepting it changes only that paragraph. A passage is suggested once. Turning it on
gives the assistant a delegation; turning it off or revoking the delegation stops it.

## Usage budget

Admins can set a monthly token budget. When it is used up, AI calls are refused until the next
month. Each call reserves its estimated prompt size before it starts, so calls running at the same
time cannot together go past the budget. A reply you stop, or that fails part-way, still counts the
prompt and what was streamed so far.
