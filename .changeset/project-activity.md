---
"@audit/server": minor
---

Project lists from the API (`GET /api/projects` and the sidebar's list) now give each project its lead (`leadUserId`) and, where the caller can read it, `activity`: open tasks, open tasks past their due day, and the time of the last change. One query answers it for the whole list.
