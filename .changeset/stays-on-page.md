---
"@audit/server": patch
---

Opening something no longer makes the page around it blink. Before, opening a thread, the members
or pinned messages of a conversation, a new message, browsing channels, a doc from the explorer, a
side pane view (backlinks, comments, history), a version, a team's members, a component's events
or settings, a component's link card or its sections in a task, or the new task dialog in My tasks
could take the whole conversation, page or explorer away for a moment while it loaded: the cursor
left the field you were in, lists jumped back to the top and open menus closed. Now only the new
part waits, with a placeholder in its place, and everything else stays as it was. Opening an
administrator's view of a private channel and a component's page no longer blink the whole app.
