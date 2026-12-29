# AI assistant

The assistant is a component that comes with the server: the owner turns it on, and an admin then
enables AI and turns on features one by one (see the [admin guide](../admin/assistant.md)). A user
can use AI only if their workspace role is in the allowed roles (default: owner, admin, member;
guests are excluded) and a default provider is configured. Until all of this holds, nothing of AI
shows anywhere: no button, panel, command or menu entry. It appears on the pages you have open as
soon as it does, and goes the same way when an admin turns it off.

Your own settings are under **Settings → Components → Assistant**. **Use AI** there turns it off
for you alone: everything of AI goes for you but that switch, and turning it on again brings it
back at once.

When AI is enabled, text needed for each request is sent to the provider the admin configured. See
[security model](/security#ai-data-handling).

## Assistant panel

Open the panel with **Assistant** in the top bar, **Ask the assistant** in the command palette, or
Ctrl+Shift+L (⌘+Shift+L on a Mac). From 1024 px wide it sits beside the page, which stays usable;
drag its edge to make it wider or narrower. On smaller screens it opens over the page, and on a
phone as a sheet. It stays open, with its conversation, as you go from page to page, and it is open
again when you come back. Escape or **Close** closes it and puts you back where you were.

It uses what you have open: the project, the task, doc or channel, and the cards you selected,
shown under the message field. Remove any of them before you send; a new page brings them back.
**Insert** puts an answer into the text you last wrote in, and **Undo** takes it out again.

The answer appears as it is written. Scroll up to read earlier answers: the page stays where you
are while the answer goes on. **Stop** ends an answer and keeps what arrived; **Retry** asks the
same question again. If your connection drops in the middle, your question is kept: retry once
you are back online. Open in two windows, each shows the other's new conversations and answers.

Find an older conversation by its title in the list at the top, start a new one with **New
conversation**, or delete one. The assistant answers in your language and can look up information
through read tools:

- search the workspace (documents are searched section by section, cut at headings; answers cite
  the section they used as a `[[Doc#Heading]]` link that opens at that heading)
- list your tasks, get a task, get a document
- say who you are

Read tools return only what you could see yourself. If you later lose access to an item a past
result was about, that result is hidden in the conversation and is no longer sent to the model.
**Looked at** under an answer names what it read ("your tasks", "a search"); what it proposes shows
as a proposal of its own. Once an answer is complete, a screen reader hears its first sentence
("Assistant: …").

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

Proposals appear as pending, with what they would change; a document edit shows the lines it
removes and adds. Approve to run the change with your permissions, or reject it. If someone
changed the document after the edit was proposed, approving it is refused and nothing of their
change is lost; ask again for a new proposal. Proposals expire after 24 hours. You receive an inbox
notification when a proposal is created, and every waiting proposal is under **Changes to review**,
linked from the panel.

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

Each action is one request to the provider, made only when you pick it. They show only while AI
works for you: a provider is set up, AI is on for the workspace and for you, and the action's
feature (editor, chat, board) is on; they appear and disappear without a reload when an admin or
you change that.

- **Texts** (docs, task descriptions, comments): select text and open **More actions** in the
  selection bar, or open the text's menu (**Assistant** in a doc's **Actions** menu, the menu
  under a description or comment being written) for the whole text. **Rewrite**, **Make
  shorter**, **Fix spelling and grammar**, **Translate** (pick the language in the result) and
  **Summarize**. The result shows
  under the text while the text you selected stays marked, and nothing changes until you choose:
  **Replace**, **Insert below**, **Copy**, **Try again** or **Discard** (Escape also discards and
  selects the text again). Replace and Insert below are one step of Undo. If the selected text
  changed in the meantime, by you or someone else editing the doc, Replace is not offered, so
  nobody's edit is written over. A summary is never put in place of the text.
- **Link unlinked mentions** (**Assistant** in a doc's menu) finds other docs you can see and edit
  that name the doc (its title or an alias) in plain text, lets the model drop the ones that mean
  something else,
  and proposes each remaining one as a link. Approving a proposal links the first mention in that
  doc, exactly as the doc's unlinked-mentions section does, and checks that you may still edit it.
  Docs you cannot see are never read or sent to the model.
- **Continue writing** and **Extract tasks** (**Assistant** in a doc's menu) ask the assistant in
  the panel, as your own question, to write on from where the doc ends or to find its action
  items. The addition comes
  as a change to the doc, each action item as a task; nothing changes until you approve it.
- **Chat**: **Summarize the conversation** (a channel's menu, or beside the message field of a
  channel or a thread) reads the last 40 messages of the channel, or of the thread, and answers in
  the assistant panel. **Draft a reply** (beside the message field) writes a reply into the field;
  nothing is sent until you send it.
- **Board** (a column's menu, a task's menu): **Summarize the column**, **Triage the column**
  (suggested moves, as proposals) and **Break down into subtasks** (each subtask a proposal). They
  answer in the panel, with the proposals to approve.
- **Calendar**: an event's **More** menu has **Suggest an agenda** and **Prepare for the meeting**,
  and the calendar's **More for these days** has **Summarize the week**. They ask the assistant in
  the panel, as your own question; it reads the event or the week through the calendar and can
  propose an event.

When a request is refused, the result says what to do: the monthly budget is used up (an admin can
raise it), the provider refused (try again, or ask an admin to test the provider), the assistant
cannot reach its provider (an admin can check it in **Admin → Assistant**), or you are offline.

## Digest

Someone who may change a project's settings can turn on its weekly digest, and choose one of the
project's channels for it (by default the project's own). It is posted on Monday at 09:00 UTC,
covering the last seven days, written by the assistant for that person: it shows under their name, marked **with the
assistant**. It holds only tasks every reader of the channel may read; a week where none of them
changed posts nothing.

Turning it on gives the assistant a delegation to post for you, listed with your other
delegations. The digest stops, and you get a notification saying why, when you revoke that
delegation, lose the right to change the project's settings or to read the channel, or the channel
is gone.

## Doc upkeep

Doc upkeep is yours to turn on, in your assistant settings; it is off until you do. While it is
on, when a task or message one of your docs links to changes, the assistant reviews that doc (once
things are quiet for a minute) and suggests fixes to text that no longer matches. Your docs are
those you edited last, or own when nobody edited them since. Each suggestion shows as your
comment on the quoted passage, marked **with the assistant**; one inside a single paragraph also reaches you as a
proposal, and accepting it changes only that paragraph. A passage is suggested once. Turning it on
gives the assistant a delegation; turning it off or revoking the delegation stops it.

## Usage budget

Admins can set a monthly token budget. When it is used up, AI calls are refused until the next
month. Each call reserves its estimated prompt size before it starts, so calls running at the same
time cannot together go past the budget. A reply you stop, or that fails part-way, still counts the
prompt and what was streamed so far.
