---
"@audit/server": patch
---

In source mode, saving two edits in one paragraph no longer brings back what someone else deleted between them at the same time, and words two people type at the same spot no longer run into each other. Typing at the end of a list item in source mode no longer gives its text a new block id, so links to it keep working.
