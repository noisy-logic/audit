---
"@audit/web": minor
"@audit/server": minor
---

The AI assistant has its screens again, in the new interface.

- **Nobody sees AI until it works for them.** Without a default provider, with AI off for the workspace, or with AI off for you, there is no AI button, panel, command or menu entry on any page. Only the admin page that connects a provider stays, for those who configure AI. When AI comes or goes, the pages already open follow at once, without a reload. Nothing is sent to a provider until someone asks the assistant something.
- **Turn AI off for yourself** with **Use AI** under **Settings → Components → Assistant**; the switch stays there to turn it on again.
- **The assistant's panel** opens from **Assistant** in the top bar, the command palette or Ctrl+Shift+L. From 1024 px it sits beside the page, which stays usable; on smaller screens it opens over the page, as a sheet on phones. It stays open with its conversation from page to page, and Escape closes it.
- It uses what you have open (the project, the task, doc or channel, selected cards), which you can remove before sending, and **Insert** puts an answer into the text you last wrote in, with Undo.
- Answers appear as they are written without moving what you are reading; **Stop** keeps what arrived, **Retry** asks again, and a dropped connection keeps your question. Long conversations stay fast, and two windows follow each other.
- Proposed changes show what they change, a document edit line by line, and wait under **Changes to review**. An edit to a document someone changed since is refused instead of overwriting their change.
- Admins set up providers, roles, features, the budget and usage under **Admin → Components → Assistant**; a project's weekly digest is in the project's settings.

For component authors: components can add a **panel** of the whole app and **actions** in the app's menus (`panels`, `actions` in the manifest and in `defineWeb`), read what the person has open with `context.openContext` and write into a text field undoably. `available` may answer `"settings"` to keep only the person's own settings. See `docs/components/web-api.md`.
