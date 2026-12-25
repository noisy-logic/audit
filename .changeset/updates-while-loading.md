---
"@audit/server": patch
---

A change that arrived while a list was loading for the first time could be missed until the next visit, for example a new backlink. The list now asks again.
