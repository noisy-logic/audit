---
"@audit/web": patch
"@audit/component-sdk": minor
---

Screens open faster, most of all on phones. A page now loads only the part of the app's connection to the server it uses, so opening a doc, search or the sign-in page takes about a quarter less work. A doc shows its saved text right away, before its live copy has arrived, and becomes editable where you clicked as soon as it can be written. Opening a task's menu on the board answers sooner, and the board no longer jumps back to the top when a task opens. A screen no longer asks the server for the same thing twice, and the Mail badge is read once per page. Component authors can name the first reads of their pages, in the manifest or the web module, so the app starts them together with the page's code.
