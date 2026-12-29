---
"@audit/web": minor
"@audit/server": minor
---

Fixes from the second review of the screens:

- **Signing in**: the last way someone signs in cannot be removed any more, and a password reset link works for an account whose password sign-in is gone. Before, both could lock a member out for good.
- **Nothing you typed is lost**: a description, comment or message survives a reload right after typing; Escape closes an open list, not the form around it; a changed event form asks before it closes.
- **Stays on the screen**: opening a filter menu or a panel no longer takes the page away for a moment, and losing the network while parts of a page load leaves the page where it is.
- **Faster**: roles on many items are read in one pass (a board of 2,000 tasks in half the time, a month of the calendar in a tenth); pages open one connection for live updates instead of several; memory no longer grows with every page visited; long docs show their text first and typing in them is smoother; dropping a card and opening its menu react quicker.
- **Tasks**: a task's activity says what changed, from what to what. List titles are links. Labels start in different colours and can be taken off several tasks at once. A project's role that adds nothing beside a wider one says so.
- **Docs and chat**: Delete is last in every menu and the assistant's entries share one. An imported file's `title` names the doc. Other people's carets are visible. Creating a task from a message starts in the channel's project.
- **Search**: a title typed exactly comes first in the palette, whatever it is.
- **Calendar**: **Schedule an event** opens over the task, with its title and the project's calendar. Two calendars of one name say which is the team's. Times name the zone they are shown in.
- **Assistant**: an AI server on a private address that this server does not allow says which setting allows it.
- **Admin**: the audit log reads in words, with names. Branding applies at once, and any brand colour keeps the text on it readable: bright ones get black text.
- **Keyboard and screen readers**: focus stays in place after deleting, moving, joining, switching boards and closing panes; undo notices wait ten seconds and F8 reaches them; at 400 % zoom every page can be read.
