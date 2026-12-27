---
"@audit/server": patch
---

Lists over many items load faster on larger workspaces. The app's database connections no longer let Postgres compile its permission checks, which took far longer than running them.
