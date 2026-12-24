---
"@audit/server": minor
---

A link to something private no longer shows its title to people who cannot open it: search, backlinks, chat, tasks, events, exports, notifications and the assistant say "Restricted item" instead. The search index is rebuilt once in the background after this upgrade; results stay available while it runs, some without a preview. An open doc still carries the titles of its links to everyone who can open that doc; see the security page.
