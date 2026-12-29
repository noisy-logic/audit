---
"@audit/web": patch
---

Fixes from the first review of the screens:

- Titles no longer shrink to nothing at tablet widths (My tasks, the board, the list).
- Home and the inbox no longer scroll sideways on a phone, and a whole row can be tapped.
- Inbox rows start with what they are about instead of "Task overdue"; Escape closes the item open
  beside the list; on a phone the views are one picker.
- "3 new" on home is readable in the dark. Home and My tasks count your open tasks the same way,
  and "more due this week" opens My tasks filtered to exactly those (the new **Late or due this
  week** filter).
- A component's notification shows its own icon and says what it is ("Invited to an event: Hiring
  sync").
- Tables (projects, admin pages, components) turn into a list when they are narrow, also on a
  tablet; board and list headers put search and filters on a row of their own there.
- The sidebar keeps its rows still while components load, lists components' pages and sections in
  the same order every time, shows your last three recent items, and its Back always names the
  parent (Projects, Home). On a phone, More is marked while you are on a page it holds.
- Project settings and project docs have the board's top bar (Projects / Engineering / …).
- Members has an **Invite people** button. Admin overview numbers are formatted and keep their unit.
- Email switches show off while email is not set up. What a component adds is grouped by kind.
- Empty states share one quiet shape; Tags with no tags says how to make one.
