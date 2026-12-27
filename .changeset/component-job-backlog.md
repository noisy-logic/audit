---
"@audit/server": patch
---

A component's waiting jobs run one after another instead of one every two seconds or so: after a burst of changes, the assistant's search index and other components' background work catch up in moments rather than minutes.
