---
"@audit/server": patch
---

Chat, Calendar and Mail polish before 3.0.

- Chat: Add reaction opens the reactions again. Channels keep their order by name; reading one no longer moves it. After deleting a message, focus goes to the next message. A new channel opens with its message field focused and its row in view. "(edited)" sits after the text, file cards fit their name, one "Jump to new messages" band at the top, and on phones Members and Pinned are in the conversation's menu so the name has room. Long channel names are cut after a whole word.
- Calendar: an event shorter than a day that crosses midnight is timed in every view, never "All day". Dragging an event shows its new times, and a moved single event can be undone. Week and day views open at the current time when today is in view, event blocks show the time first, new events start in the last calendar used (else your own), a clicked event keeps focus after its panel closes, the calendar's colour field shows the chosen colour and applies at once in project settings, and the toolbar follows larger text sizes.
- Mail: a refused server name is explained under its field, and focus goes to the field to fix after a failed connection.
