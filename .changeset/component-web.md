---
"@audit/web": minor
---

Installed components now show in the app: their pages under `/x/<id>`, entries with badges in the sidebar and the command palette, personal and workspace settings panels, slash commands and blocks in docs, results on the search page and in the palette, and notifications that open their page. The owner manages them under **Admin → Components**, which says before every install that a component runs with the server's full access. A component that breaks shows a message with a retry and never takes the rest of the app with it; a block whose component is missing or turned off shows its source, and the doc's Markdown never changes.
