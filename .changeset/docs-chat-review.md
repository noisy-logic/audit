---
"@audit/server": minor
---

Docs and chat read better on tablets, half a screen and the keyboard:

- **Chat** at 768 px: where the list of conversations and a conversation do not both fit, `/chat` is the list and each conversation has the whole width, as on phones. The conversation's buttons keep only their icons when it is narrow.
- **Chat by keyboard**: the messages are one Tab stop. The arrows move between messages, Tab reaches the focused message's own buttons and then the message field, and typing a letter on the messages starts a message. The keyboard map (`?`) lists the keys.
- A message not sent yet stands under your own name, never under the person who wrote before you. Thread replies get a line for each new day, and the "New" line is no longer red.
- **Saved**: each message names its conversation, shows a short date, and has **Remove from saved**. A saved message carries a mark in the conversation. A notice no longer covers a thread's reply box.
- **Docs**: the files and the side pane stand beside the doc only while the doc keeps room to be read (both docs in a split); otherwise they open over it. At very large zoom the tabs, the text and the status bar scroll together.
- `/docs` lists the projects whose docs live in them, under **In projects**. With no doc open the page says so once, with **New doc**, and the tab bar shows a **New tab**.
- Long doc names keep their end in the file tree and the tabs, and show in full on hover.
- **History** says when versions are kept: one a day while a doc changes, one before each edit by the assistant, and those you save. A changed line shows the words added and removed instead of the whole line twice.
- After **Alt+F10**, Escape and Tab bring you back to the text.
- Pictures in a text are framed, no taller than most of a screen, and open whole on a press; a pasted one appears once it can be shown, and **Uploading…** stays in view.
- Web addresses wrap between their parts, not inside a word.
- One word everywhere: **doc**.
- Task pages: the sections of components always come in the same order and under the task's own headings; the top bar names a task `#7` inside its project.
- **GitHub**: on a narrow card **Create task** goes under the issue's details; GitHub's pages carry their own mark; with an app set up, registering another waits behind **Register another app**.
