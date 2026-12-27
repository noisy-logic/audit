---
"@audit/server": major
---

The AI assistant is now a component that comes with the server, instead of a part of it. The owner turns it on and off under **Admin → Components**, like the calendar; its settings, providers, usage and reembedding are on its own admin page.

**Stop every running server before you upgrade.** The upgrade moves the assistant's data to a new place in the database, and an old server still running would not find it.

If AI was on in your workspace, the assistant stays on after the upgrade and nothing is lost:

- Every conversation, message, proposal, setting, personal preference, usage record and provider stays as it was. No AI provider is asked anything during the upgrade.
- Provider keys are sealed again for the assistant and keep working. A key that no longer opens (the server's secret changed) must be entered again; testing the provider shows it.
- Each project's weekly digest keeps posting in the project's channel, for the person who turned it on. A digest whose project has no public channel any more stops, and that person gets a notification saying why.

What changes:

- **A model server on your own network** (Ollama, vLLM): `AI_ALLOW_PRIVATE_BASE_URL` is no longer read. List the server for the assistant in `COMPONENT_PRIVATE_HOSTS`, such as `assistant=ollama:11434`; until then the assistant reaches public https providers only. A server that still sets the old variable says so at start.
- **Doc upkeep is now each person's choice.** Nobody has it on after the upgrade; each person turns it on in their assistant settings. Suggestions made before stay in their docs as the assistant's comments, and are not suggested again, but can no longer be accepted as edits.
- **Weekly digests** can post in any of the project's channels, and stop, saying why, when the person who turned them on revokes it or loses their rights.
- **Semantic search** may miss some items after the upgrade: the server rebuilds its search text at the first start, and passages whose text changed wait for their vector without asking a provider. The server log says how many wait, and so does **Reembed** on the assistant's admin page. Run **Reembed** once (or `audit component assistant reembed`) if you use semantic search.
- Scripts using the API must change address: `/api/ai/…` and `/api/admin/ai/…` are now under `/api/components/assistant/…`; `audit reembed` is now `audit component assistant reembed`. The routes are listed in `docs/components/assistant.md`.

If AI was off, the assistant is installed but off after the upgrade, as in a new workspace. While it is off nobody sees AI and no provider is asked anything; turning it on brings everything back. Purging it deletes its conversations, providers, keys, digests and passages for good, and nothing else.

For component authors: `host.items.text` gives a doc's `sections` (heading, anchor, text); `host.docs` adds `unlinkedMentions`, `linkMention`, the doc's `author` and `editParagraph`'s `commentId`; doc comments carry `assistedBy`; `startTestServer({ enable })` turns on a bundled component the server takes over. Offer the assistant tools through `assistant.tools`, described in `docs/components/assistant.md`.
