---
"@audit/server": minor
---

The assistant's one-shot actions are back in the new interface, where the text or item is: rewrite, make shorter, fix spelling and grammar, translate and summarize a selection or a whole text (docs, task descriptions, comments); link a doc's unlinked mentions; summarize a channel or a thread and draft a reply into the message field; summarize or triage a board column and break a task down into subtasks; suggest an agenda for an event, prepare for a meeting and summarize the calendar's week.

- A text action's result shows under the text as a preview, with Replace, Insert below, Copy, Try again and Discard. Nothing changes before you choose, Replace and Insert below are one step of Undo, and text someone changed in the meantime is never written over.
- An action shows only while AI works for you and its feature is on, and appears or goes without a reload. None asks the provider anything before you pick it. A refusal says what to do (the budget, the provider, being offline).
- A comment or message the assistant wrote for someone (doc upkeep, weekly digests) is marked **with the assistant** beside their name, in docs and tasks as in chat.

For component authors: a text field's `offer` shows a component's text as such a preview; `context.actionsFor(place, { item, period? })` lets a component offer the app's actions on its own items (the calendar does, for events and the days it shows, with the new `event` place); an `OpenItem` may name its `parent`; `host.chat.recent` reads a thread with `threadRootId`; the calendar offers the assistant a `get_event` tool.
