# Docs

Docs are collaborative documents. Several people can edit at once; changes sync live over the
collaboration connection at `/collab`.

Without a connection you can keep editing an open document. The edits are kept in the browser tab
only, never written to the device, and sync when the connection is back. Until then the browser asks
before the tab closes or reloads, and signing out asks before discarding them.

## Roles

| Role      | Can                                    |
| --------- | -------------------------------------- |
| viewer    | Read                                   |
| commenter | Read and comment                       |
| editor    | Read and edit                          |
| manager   | Read, edit, change settings and access |

Viewers and commenters see a read-only editor.

## Creating a document

Start from a blank document, a template (**meeting-notes**, **rfc**, **decision-record**,
**runbook**, **project-brief**), or a Markdown file import. Use the slash menu inside the editor to
insert blocks. New documents go in the folder of the document you have open; see [Folders](#folders).

## Writing with Markdown

Markdown typed in the editor turns into formatting as you type, in docs, task and event
descriptions and comments:

| Type                                               | You get                                 |
| -------------------------------------------------- | --------------------------------------- |
| `# ` to `###### `                                  | Headings                                |
| `- `, `* `, `1. `                                  | Bulleted and numbered lists (Tab nests) |
| `[ ] `, `[x] `, `- [ ] `                           | Checklist items                         |
| `> `                                               | Quote                                   |
| ` ``` ` then Enter (or ` ```ts ` for a language)   | Code block                              |
| `---`                                              | Divider                                 |
| `**bold**`, `*italic*`, `~~strike~~`, `` `code` `` | Inline formatting                       |
| `[text](https://…)`, or a pasted URL               | Link                                    |
| `$x^2$` (also in chat)                             | Inline formula                          |
| `$$` then Enter, or `$$x^2$$` on its own line      | Display formula                         |

Pasting text that reads as Markdown inserts it formatted; text copied from a web page or another
editor keeps its formatting, and plain sentences stay plain. Images from other sites become links,
since only uploaded files are shown as images. **Copy as Markdown** copies the selection (next to
**Comment on selection**), or the whole document (**Copy as Markdown** in its **…** menu). In a
description or comment, select the text first (Ctrl/⌘ A for all of it).

Links are underlined in the link colour. While editing, a click places the cursor in the link and
Ctrl/⌘-click opens it in a new browser tab; in reading mode and everywhere text is shown read-only,
a click opens it. To open a linked document beside the one you are in, use **Open to the side** in
the link's menu.
Links to pages of audit open in the app; other sites open in a new tab.

Formulas are TeX, rendered with KaTeX. Click a formula (or select it and press Enter) to edit its
source: Enter saves an inline formula, Ctrl/⌘+Enter a display formula (which previews as you type),
Escape cancels, and saving an empty source removes the formula. A formula with a mistake shows its
source in red with the error, and the rest of the document still renders.

Headings and foldable callouts (`> [!note]+`, or `-` to start folded) fold: use the arrow next to
a heading or at the top right of a callout, or press Ctrl+Shift+[ to fold and Ctrl+Shift+] to
unfold the section the cursor is in (⌘+Alt+[ and ⌘+Alt+] on a Mac). A folded heading hides
everything up to the next heading of the same or a higher level. Folds are yours alone: they are
remembered on this device for each document, reading mode keeps them, and nobody else's view
changes.

### Live preview

In a document, the line holding the cursor shows its Markdown around the formatting, as in
Obsidian: `**` around bold, `*` italic, `~~` strike, `==` highlight, `<u>` underline, backticks
around code, `[text](url)` around links, `#`s before a heading, `>` before a quote, `[[Title|alias]]`
around wikilinks and `$` around formulas. The syntax hides again when the cursor leaves the line or
the editor loses focus. It is only drawn for you: nothing is saved and other people editing the
document do not see it.

Edit the syntax as text with the keyboard:

- **← / →** step over a marker, so the cursor can sit just inside or just outside the formatting
  (`**bold|**` or `**bold**|`) and typing continues on that side.
- **Backspace** just after a marker, or **Delete** just before one, removes the formatting (both
  of its markers). At the start of a heading, Backspace removes one `#` (the last one turns the
  heading into a paragraph); at the start of a quoted line, it takes the line out of the quote.
- Stepping into a link's `(url)`, or into a wikilink, opens its source in a small field (clicking
  the address or the `[[ ]]` does the same). Arrowing past either end or Enter saves it, Escape
  cancels. An empty address removes the link, an unsafe one is refused. In a wikilink, changing
  only the alias or heading keeps the linked item; a different title becomes an unresolved link to
  that title, and an empty source removes the link. A heading link shows the heading's current
  text (`[[Roadmap#Next steps]]`); typing another heading's text links to that heading, and the
  link keeps following it when the heading is renamed. The source names the linked item by its
  current title; a link to something you cannot see keeps its "Restricted item" chip between the
  brackets and has no source to edit.
- A formula is edited as above: → selects it, then Enter opens its TeX.

### Source mode

Source mode edits a document as plain Markdown in a code editor, with syntax highlighting, `[[`
completion for links and, if you turn them on, Vim keys. It is off until an admin turns it on for
the workspace (**Admin → Workspace → Editor**) and you opt in (**Settings → Editor**); then the
**View** menu in the status bar under the document offers **Source** next to **Edit** and **Read**,
per tab.

- The text is the lossless form of the [Markdown dialect](./markdown.md), so the document comes
  back exactly as it was. The `<!--audit:…-->` comments that carry link ids are hidden, and the
  cursor steps over them; block ids (`^a1b2c3`) are shown dimmed at the end of their line.
- Before the first change you make in source mode is saved, a named version, **Before source
  mode**, is saved, so you can restore the document if something goes wrong. Until that version
  is saved, your changes wait (and it is retried); opening source mode just to read creates no
  version.
- Changes that cannot be saved yet are never dropped. If the version keeps failing, or the
  Markdown cannot be saved, they are kept in this browser, also when you leave source mode, close
  the tab or reload, and the document says so with **Retry**, **Copy the text** and **Discard**
  (which asks twice). Retry saves them on top of whatever changed since.
- **Copy as Markdown** and the **AI** menu work in source mode too: they copy the document as it
  reads in the editor, and rewrite or insert at the selected Markdown.
- Your edits are saved after a short pause, block by block: blocks you did not change are left
  alone, so people editing in live preview keep typing undisturbed and see your changes as they
  land. If someone else changed the block you edited in the last 2 seconds, saving waits until
  they pause (at most 10 seconds), then compares again. Their edits appear in your text as they
  arrive, without moving your cursor.
- Text that cannot be saved (for example, too deeply nested) is kept in the editor with a notice
  until you fix it.
- When the workspace switch is turned off, every open source-mode tab returns to live preview.

## Links between documents

Type `[[` to link a document, folder, task, person, channel or event. `[[Doc#` lists that document's
headings and `[[Doc#^` its blocks; `[[#` and `[[#^` list the headings and blocks of the document
you are in, `[[@` people and `[[~` channels. `|` sets the text the link shows: `[[Roadmap|the plan]]`.
After a project's name (`[[engineering/`) the menu lists only that project, its files too, below a
row for the project itself: Enter on that row links the project, Tab or `/` completes its name.
Which link a typed name makes when docs, folders, files and events share it is set out in
[Markdown dialect](./markdown.md#projects-and-tasks).

Links show the target's current title (and `Title › Heading` for a heading), so renaming a
document or a heading never breaks them. Hovering a document link previews the linked section.
A target you cannot open shows **Restricted item**. Clicking a link opens the document at the
heading or block; a link within the same document scrolls to it. A link to a private document
still carries the title it was given in the document's shared editing state, which everyone who
can open the document it is in receives (source mode shows it, and copying from source mode copies
it), so don't link a private document from a wider-shared one when its title itself is
confidential.

A link to a document that does not exist yet (`[[Not yet written]]`) is dimmed. In a document you
can edit, click it and choose **Create “Not yet written”**: audit links an existing document with
that title or alias if you can see one (nearest folder first), otherwise creates it next to the
current document, and then resolves every such link in the documents you can edit. Otherwise a
link typed or pasted unresolved is resolved by title when you save it, among the documents you can
see; one somebody else left unresolved stays as they wrote it when you edit their document.

**Aliases**, set in the properties panel (comma-separated, up to 20), are other names a document
answers to: `[[Alias]]` finds it in the `[[` menu, the quick switcher and on import, and the link
keeps the document's real title.

A link may name the folders above a note, as in Obsidian: `[[Plans/Roadmap]]` links the note
"Roadmap" in a folder "Plans" when several notes share that name. A link without a path picks the
note in the same folder first, then in the same project, then the one with the shortest path.
Folders you cannot see never match. A link to a name several things answer equally stays dimmed,
and opening it says so: write it longer, with the folder or the project first, or pick it from the
`[[` menu.

## Tags

Docs and tasks share one tag space. Type `#` and a name (`#release`, nested as `#area/sub-tag`)
in a doc or a task description: it becomes a tag once you type a space or punctuation, and while
you type, tags already in use are offered (Enter or a click picks one). Tags are lowercase letters,
digits, `_` and `-`, with `/` between levels; a tag cannot be only digits. Click a tag to open it.

- **A doc** carries the `#tags` in its text and the tags of its `tags` property (a list in the
  properties panel; Markdown import reads front matter `tags` into it and export writes it back).
- **A task** carries its description's `#tags` and the tags in its **Tags** field, as one set:
  writing `#x` in the description adds `x`; deleting the description's last `#x` removes it;
  adding a tag in the field leaves the description alone; removing a tag in the field also turns
  its `#x` in the description into plain text. Comments, events and chat do not tag.
- **Tags** in the sidebar lists every tag with how many docs and tasks carry it (a parent counts
  its nested tags). Opening a tag lists every doc and task carrying it or a tag nested under it.
  Counts and lists include only what you can see: a tag used only on items hidden from you does
  not appear at all.
- `tag:area/sub` filters search, the quick switcher (`Ctrl/⌘ O`) and the task list and board
  search boxes; the list and board also have a tag filter, kept in saved filters.

### Embeds

Type `![[` (or choose **Embed doc or section** in the slash menu) to embed a document in another,
read-only. The picker lists documents, tasks, people, channels and events; `![[Doc#` lists that
document's headings and `![[Doc#^` its blocks, so you can embed one section (a heading and what
follows it up to the next heading of the same level) or one block. Tasks, events, people and
channels embed as cards, and an uploaded image (`![[photo.png]]` from an import) shows as the image.

An embed shows the target as it is now: when someone edits the target, every open embed of it
updates. The header opens the target at the embedded heading or block. Each reader sees only what
they may open: a document they cannot see, and one that does not exist or was deleted, both read
**Restricted item**. Embeds inside embeds render three levels deep, then show a link instead; a
document that embeds itself, directly or through another document, shows a notice rather than
repeating. Embeds and their targets appear in the backlinks panel. Chat shows an embed as a link.

## Folders

The docs explorer works like Obsidian's file explorer. Each project, and the workspace space, has
its own tree of **folders** and **notes**. A folder holds notes and other folders; a note never
holds anything. Folders and notes share one order inside their folder.

- **New note** and **New folder** go in the folder of the note you have open (or the folder you
  selected), named "Untitled" until you rename them. A new note can start from a template or from a
  Markdown file.
- **Sort** by your own order (drag to arrange it), by name (A to Z or Z to A, numbers in natural
  order: "Note 2" before "Note 10"), by modified time or by created time, newest or oldest first.
  Every sort except your own order lists folders first, as Obsidian does; time sorts keep folders
  by name.
- Which folders are open is remembered per person and per project in this browser, across reloads.
  **Reveal the open document** opens the folders above the note you are reading and selects it;
  **Collapse all** closes every folder.
- The explorer's header has **New document**, **New folder**, **Change sort order**, **Collapse
  all** and **More doc actions**: a new document from a template, in another project or as
  today's daily note (and **Today's project note** where the project keeps one), **Reveal the open
  document**, and **Import Markdown file…**, **Import vault…** and **Export**. An imported
  Markdown file opens in a tab of its own, named by its front matter's `title:` (else by the
  file); front matter it could not keep is named in a notice.
- Right-click a row, or press its **…** button, for its menu: **Open in new tab** and **Open to the
  side** for a note, **New document** and **New folder** inside a folder, **Rename**, **Move to…**
  (search any folder by its path), **Export** (a note as Markdown or HTML, or as a vault), and
  **Delete**. With several rows
  selected, **Move to…** and **Delete** act on all of them. A folder link opens the explorer on
  that folder (`/docs?folder=<id>`, or `/p/<address>/docs?folder=<id>` in a project).
- **Delete** moves the note, or the folder with everything inside it, to the trash, and the notice
  offers **Undo**, which brings it all back where it was. Deleting a folder takes only what you can
  see; anything inside it you cannot see moves up to the nearest folder that stays, so a delete
  never destroys or reveals other people's documents.
- The quick switcher (`Ctrl/⌘ O`) shows the folder path of each note and searches by path, as
  Obsidian does: `work/no` finds notes starting with "no" in a folder whose name contains "work".
  Breadcrumbs above a note show its folders. When two open tabs hold notes of the same name, each
  tab adds the folders that tell them apart.
- Daily notes live in a **Daily notes** folder: your own (private to you) for your daily notes, and
  one per project for its shared daily note. audit creates it with the first daily note. A project
  keeps a shared daily note once a manager turns on **Keep a shared project daily note** in the
  project's settings.
- A note opened to the side has **Swap panes** and **Close split** in its bar.

### Keyboard and dragging

In the explorer, `↑` and `↓` move between rows, `Home` and `End` jump to the first and last, `→`
opens a folder (again: steps into it) and `←` closes it (again: steps out to its folder). Typing
letters jumps to the next row starting with them. `Enter` opens a note (`Ctrl/⌘ Enter` beside the
open one) or opens and closes a folder, `F2` renames, `Delete` deletes the selection.
`Shift ↑`/`Shift ↓` and `Shift`-click select a range, `Ctrl/⌘`-click and `Ctrl/⌘ Space` add or remove
one row, `Ctrl/⌘ A` selects every row shown. `Alt ↑`/`Alt ↓` move the selection up and down in
your own order, `Alt ←` moves it out of its folder and `Alt →` into the folder just above it.

Drag one row or a selection onto a folder to move it in, or between rows to place it (in a sorted
view, between rows means into that folder). A folder cannot go into itself or into a folder inside
it. Holding a drag over a closed folder opens it; dragging near the top or bottom edge scrolls the
list.

### Who can see a note

A note follows the access of its folder and project until it is **restricted**. Then only people
given access to the note itself, and the workspace's owners and admins, can open it; access to its
folder or project no longer reaches it. Someone who cannot open it sees **Restricted item** in
links and "You can't open this document" at its address, never its title.

People who manage a note turn **Restricted** on and off under **Properties → Access**, below the
note's title, which says in words who can open it. A restricted note shows a lock and
**Restricted** beside **Properties** even when they are folded. Owners and admins can also press
**Show who can open it** to list each person with their role, as the access review does; that look
is recorded in the trail.

### Moving and who can see it

A folder's restriction and grants apply to everything inside it, as a project's do. Moving a note
or a folder into another folder can therefore change who can see it. When it would, audit asks
first, saying how many people would start and how many would stop seeing it and how many items
move; the move happens only once you confirm. Moving into another project works the same way.

### Documents that had sub-documents

Before folders, a document could hold other documents. Upgrading turned each such document into a
folder of the same name, in the same place, with the same restriction and grants, holding the
document itself as its first note and its former sub-documents after it, so everyone sees exactly
what they saw before. A document that held sub-documents but had no text, versions, comments,
links to it, aliases, properties, icon or review became a plain folder with the same id, and its
links keep working. The daily notes folder and the root of each imported vault became real
folders the same way.

The backlinks panel lists documents and tasks that link to the current document, each once, with
how it refers to it (for example "links, embeds") and the count per section.

## Comments

Select text and press `Ctrl Alt M` (or **Comment on the selection** above the note) to comment on
it, or write in the **Comments** tab of the side pane to comment on the whole note. Open comments
are highlighted in the text, also in reading view; a click on a highlight opens its comment, and a
click on a comment's quote shows its text. Comments stay attached to that text as it changes; a
comment whose text was deleted stays and says so. Replies are threaded. You can resolve, reopen,
edit or delete comments. Comments and replies others write arrive while the note is open.

## Versions

Versions are numbered per document, with three kinds:

- **auto**: written when the AI applies an approved edit, and when stored updates are compacted.
- **named**: created explicitly with a label (1–120 characters).
- **restore**: written when you restore an older version.

Saving content alone does not create a version. The **History** tab of the side pane lists the
versions with who saved them and when, and names a new one. A version opens with its changes since
the one before (added lines marked +, removed lines −) or its whole text. **Restore this version**
asks first, and saves the text as it is now as a version, **Before restoring a version**, so you
can go back.

## Freshness review

A document can have a review interval of 1–3650 days, set with its owner by the document's managers
under **Review** in its properties. When the interval passes since the last verification, the
document is marked due ("Needs review" beside **Properties**) and its owner receives a
"document review due" notification (at most once per interval). Anyone who can edit it selects
**Mark verified** to reset the timer. The last line of the properties says who created the document
and who last edited it.

## Export

Export a document as Markdown or HTML from its menu (**Export** in its **…** menu or its row's
menu); **Copy as Markdown** in the same menu copies the whole document. Markdown export is portable
by default, for Obsidian and other tools; `?mode=lossless` on the export URL keeps every link
target and block id so a re-import gives back the same document. Its aliases and properties are written as YAML front
matter, and a Markdown import reads them back; anything the import cannot carry over (an invalid
value, a link to something you cannot see) is listed after the import. See
[Markdown dialect](./markdown.md#front-matter) for the syntax.

## Obsidian vaults

**Import vault** (in the docs explorer, or a folder's menu) takes an Obsidian vault `.zip` and
imports it in the background into a new folder named after the vault, inside the folder you chose:
every folder of the vault becomes a folder (empty ones too; a folder holding only attachments does
not), notes become notes in their folder (a note named like its folder, `Folder/Folder.md`, is an
ordinary note inside it), front matter becomes aliases, tags and typed properties, `#tags` tag the
notes, and attachments become files (each under the workspace upload limit, all under its storage
quota). Links (`[[Note]]`, `[[Folder/Note]]`, `[[Note#Heading]]`, `[[Note#^block]]`, `![[embeds]]`,
images and relative Markdown links) resolve inside the vault first, as Obsidian does (a path, then a
note's name or title, then an alias; in a tie the note in the same folder, then the shortest path),
then against the docs you can see. A dialog shows progress and, at the end, a report: the counts,
and every link left unresolved or ambiguous and everything skipped (hidden `.obsidian/` files,
invalid front matter values). Limits: 5,000 notes, 20,000 entries, 1 GiB zipped and 2 GiB
unzipped, 32 folder levels. A zip with a path leaving the vault, or an entry that inflates past
its declared size, is refused whole and nothing is imported. The trail records the import as one
entry on the new folder with the counts.

**Export as vault** (a note's or a folder's menu, a project's docs, or the whole workspace)
downloads a `.zip` holding only the folders, notes and files you can read: each folder a
directory, empty ones included, each note a Markdown file in its folder, attachments under
`attachments/`, front matter with its aliases and properties, and links rewritten to the vault's
notes. A link to a file is its name in `attachments/`. Obsidian has no link to a folder, so a
folder's link is written as its path with a `/` after it (`[[Guides/]]`): Obsidian shows it as a
link to nothing, and importing the vault makes it a link to that folder again. _Portable_ is for
Obsidian; _lossless_ adds `audit.id` (and `audit.title` when the file name differs) so importing it
back gives the same docs.

The round trip is exact: a lossless export imported back gives the same folders, notes, order,
links and content, and a vault imported then exported gives back its own folders and notes. The
one exception is a folder or note name a file system refuses: a `/` in a name is written as `-`
(and the other characters file systems refuse are replaced the same way), so that name comes back
changed. A link naming a note by its alias keeps that text, and a picture embedded with a size
(`![[picture.png|300]]`) keeps it. What a vault keeps and what it does not, item by item, is listed
in [Markdown dialect](./markdown.md#obsidian-compatibility).

## AI

With AI enabled for the workspace and the editor feature on, the document menu offers rewrite,
summarize, translate (English, Portuguese (Brazil), Spanish) and fix grammar. Results appear in a
dialog; nothing changes until you copy or apply them. **Link unlinked mentions** proposes turning
the mentions listed in the doc's unlinked-mentions section into links; see
[AI assistant](./assistant.md#one-shot-actions).

When you turn on [doc upkeep](./assistant.md#doc-upkeep) for yourself, linked tasks and messages
that change can produce suggested text fixes in your docs, as the assistant's comments. A fix
inside one paragraph also reaches you as a proposal for that paragraph, by its block id. Approving
it changes that paragraph only; if it was edited or deleted since, approval answers that the
paragraph changed and nothing is written. Once the edit is applied, its suggestion comment is
resolved.
