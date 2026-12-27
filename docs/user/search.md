# Search and command palette

## Command palette

Press `Ctrl+K` (or `⌘K` on macOS) to open the palette.

- With an empty query it lists your recent items.
- Typing shows up to 20 results across tasks, documents, channels, projects and events.
- The **Actions** group creates a task, creates a document, creates an event, opens My tasks, or
  opens the inbox.
- Theme and language switches are also in the palette.

Results are limited to what you can see.

Naming a project first limits a query to it, here and in the `[[`, `@` and `#` pickers: `ops/run`
finds what is in the project `ops`, `ops#4` its tasks by number, and an exact `ops#42` finds the task
first. In the pickers the project's own row comes first; on a project's row, Tab or `/` completes
its name. Inside a project, `#` and a number offer its tasks.

## Search page

Open **Search** for full results, or pick **Search everything for “…”** at the end of the palette's
results. The page and the palette list the same results in the same order.

Filter by type, project, person (who wrote or changed it), when it was last updated (today, the past
week, month or year, or a range of your own) and "mentions me". A range takes dates as you write
them: `12/3`, `3 March`, `yesterday`, `next friday`, `in 3 days`, `en 3 días`; `next week` is its
Monday. Naming a project first (`ops/`, `ops#`) searches only that project, as in the palette.

Results come 20 at a time; **Show more results** loads the next ones. What installed components
find, such as mail, follows in a group of its own; a component's results are only ever your own.

Keyboard: `↓` from the search field goes to the results, `↑` and `↓` move between them and `Enter`
opens one.

Searchable content: task numbers and descriptions, project names and addresses, channel names and topics,
event descriptions and locations, messages, comments, document text, people, teams, and file names.

A result opens the item: an event opens its details on its day, a person the conversation with them,
a team its page (a workspace team shows only for admins; a project's team opens the project settings), and a file its preview in a
new tab. The palette opens results the same way.

Search uses full-text matching, falling back to fuzzy matching. When the assistant's semantic-search
feature is on and an embedding provider is configured, results are combined with meaning-based
matches.

Admins can rebuild the search index from the admin Maintenance page.
