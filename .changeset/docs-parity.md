---
"@audit/web": minor
"@audit/server": minor
"@audit/component-sdk": minor
---

What docs, chat, the calendar, the graph and the assistant could do in 2.1.0 is back where the new interface had lost it:

- **Docs**: **Export** a doc as Markdown or HTML and **Copy as Markdown** from its **…** menu and its row's menu; **Import Markdown file…** in **More file actions**, opening the doc in a tab of its own; **Import vault here…** on a folder; **Swap panes** in a split. An export holds what was typed a moment before.
- **Review** in a doc's properties: its managers set the interval and the owner, its editors **Mark verified**, and "Needs review" shows beside **Properties** when it is due. The properties end with who created the doc and who last edited it.
- **Project daily note**: **Keep a shared project daily note** in a project's settings, and **Today's project note** in its docs' **More file actions**.
- **Chat** shows the number of unread messages beside its sidebar entry and on the phone's bar, kept current on every page as messages come and are read elsewhere, from `GET /api/chat/unread-count` (the count and the conversations it covers), without loading the list of conversations on every page.
- **Calendar**: **Go to a date** beside the arrows, and **Link a task or doc** in an event's form and details; the task or doc lists the event under what links to it, links made in 2.1 included. Components pick items with the app's own picker, `context.pickItem`. **Graph**: **Open graph** under a doc's graph. **Assistant**: **Continue writing** and **Extract tasks** in a doc's menu.
- Copy as Markdown of a selection writes "Restricted item" for titles the reader may not see, and `tag:area/sub` in the quick switcher finds the tag again.

Not back, on purpose:

- A doc's icon before its title: nothing can set one yet.
- Ctrl/⌘-click on a link opens it in a new tab, as in Obsidian, not in the other pane of a split; **Open to the side** in the link's menu does that.
- Task descriptions and comments have no fixed formatting row: the bar comes with a selection.
- Bookmarks of docs, which nothing in 2.1.0 or since let anyone make.
