# Projects and board

## Projects

A project has a name (up to 120 characters), an **address** made from it, and a visibility:
`workspace` (everyone in the workspace can see it) or `restricted` (only people with a role on it).
Projects are `active`, `archived`, or `deleted`.

The address is the name in lower case, Latin letters without accents (`São Paulo` →
`sao-paulo`), letters and digits of other scripts as they are, everything else one `-`; at most 60
characters, and unique: a second Engineering is `engineering-2`. The New project dialog shows it
while you type. Renaming a project changes its address; the old one still leads there until another
project takes the name. Someone who may only know that a restricted project exists sees "Private
project", never its name or address.

Each new project starts with one board named **Board** with the columns Backlog, To do, In
progress and Done.

**Project settings** also hold:

- **Lead**: the person who answers for the project, shown on the projects list. Whoever creates a
  project leads it at first; **No lead** is allowed.
- **Role of everyone else in the workspace** (under Visibility, for a project everyone can see):
  what members not added to the project may do in it, from Viewer to Manager.
- **People and teams**: who is in the project and their role, from Viewer to Manager. Rights add
  up: a role given here never takes away what a wider grant gives. When a person has more through
  their workspace role or one of their teams, their row says so ("Editor through the team Design:
  this role adds nothing").
- **Boards**: add more boards, rename them, restrict one to its project's managers and the people
  and teams you add under **Who may see it**, or delete one with its columns and tasks. The first
  board opens with the project; once there are several, the board's name in the top bar switches
  to the others (on a phone, the project's name at the top), the page's heading names the board
  shown, and the address keeps it (`?board=`). A link to a board you cannot see says so and leads
  to the project's board.
  **Columns** has a picker for the board whose columns you edit.

## Columns

Each column has a category: `backlog`, `todo`, `in_progress`, `done`, or `canceled`. Moving a task
into a `done` column sets its completion time; moving it out clears it.

A column may have a **WIP limit** (1–999). Going over it shows a warning. It never blocks a move.

## Tasks

- Name: `<project>#<number>`, for example `engineering#42`, as on GitHub; inside its own project
  just `#42`. Numbers are per project. Write either in any text to link the task (see
  [Markdown](./markdown.md#projects-and-tasks)); docs and other items of a project are named by a
  path, `engineering/Runbook`. Someone who may read a task but not see its project sees only `#42`,
  in a **Private project**, and opens the task by its id.
- Title: 1–300 characters.
- Description, start and due dates, estimate (whole number 0–1000), priority (`none`, `low`,
  `medium`, `high`, `urgent`), labels, assignees.
- **Subtasks**: a parent must be on the same board. Cycles are rejected.
- **Relations**: `blocks`, `relates`, or `duplicates`. The panel shows direction, for example
  "Blocked by".
- **Comments**: threaded, edited in place, and deleted. The author of a comment can resolve and
  reopen it.
- **Activity**: the change history of the task, folded under the comments; open it with
  **Activity**. Each change says what changed, from what to what ("moved it from To do to Done").
- **Watching**: you watch the tasks you create. Assignees are notified when assigned.

Who else has the board or list open shows as faces in the top bar; in a task's panel, the faces of
those who have the same task open.

If someone else saved the description (or a comment) while you were editing it, saving shows both
versions side by side: keep yours, take theirs, or keep both, theirs first. Closing the dialog goes
back to your text; nothing you typed is lost. A change someone made to another field, such as the
title, is kept and does not ask.

A due date is a day, the same day for everyone. Whether it is today or late follows the time zone
in your profile, as every time in the app does.

## Moving tasks

Drag a card to another column or position, or use the keyboard: focus a card, press the drag key,
then use the arrow keys. Screen readers announce each step.

## Filters, views and bulk actions

- Filter by text, assignee, priority, due date (overdue, today, the next 7 days, or no due date),
  tag, or label; on a project's board and list also by **Column type**, **Open or done**, and
  **Mentions or assigned to me**. The filters are in the address, so a filtered page can be shared.
- Save a filter as a **saved view** (name up to 80 characters), rename it or delete it later. The
  board and the list share their saved views.
- Select several tasks (`Ctrl/⌘`+click, `Shift`+click for a run, or `X` on a focused task) to move
  them, assign them, add a label to them, or delete them; a deletion can be undone for ten seconds
  (`F8` reaches the notice and its **Undo** from the keyboard; the time stops while it is pointed at
  or focused).
- A card's menu (`Shift`+`F10`) has **Labels** to put a label on the card or take it off; `L` on a
  focused card opens its labels at once. **Delete** is always last in the menu.
- After a task is deleted, from its menu or the bulk bar, the keyboard focus moves to the task now
  in its place (the one before it if it was the last); with none left, to the search field.
- A middle click on a card opens the task in a new tab.

## List

The **List** page shows a project's tasks as a table: title, number, status, priority, assignees,
due date and tags. Sort it by number, priority or due date from the column headers. It has the
board's filters, saved views, selection and side panel; the arrow keys move between rows. A
row's title is a link: a click opens the task in the side panel, `Ctrl/⌘`+click or a middle click
in a new tab. **Group by**, under **Layout** in the views menu, groups the rows by status, assignee, priority or label, each under a heading
with its count; a task with several assignees or labels is under the first of them by name. A
row has the card's menu: right click, `Shift`+`F10` or its **…** button, and `L` for its labels.
On a phone the list keeps the title, on two lines, and the due date; on a touch screen a tap
anywhere on a row opens its task.

## My tasks

**My tasks** gathers tasks from every project you can see, assigned to you by default. Remove the
assignee filter to see everyone's tasks, or pick someone else. It opens as a board whose columns are
the column types: Backlog, To do, In progress, Done and Canceled. Done and Canceled hold only the
tasks changed in the last 14 days and start folded. Within a column, tasks are ordered by due date,
then by priority.

Each card shows its project and its full name (`engineering#34`). Drop a card on another column to
move it to the first column of that type in its own project; if its project has none, the card
stays and a message says why. Dropping it within its column changes nothing.

Switch between **Board** and **List** at the end of the filter bar. Your choice is remembered and
is part of the address. My tasks also filters by project; a label filter appears once one project
is chosen. **New task** asks which project the task goes to.

## URLs

| Page     | URL                       |
| -------- | ------------------------- |
| Board    | `/p/<address>/board`      |
| List     | `/p/<address>/list`       |
| Task     | `/p/<address>/t/<number>` |
| My tasks | `/my-tasks`               |

## AI on the board

When the AI assistant is enabled and the board feature is on, the board offers **Backlog triage**
(suggests moves as proposals you approve), **Summarize column**, and the task panel offers **Break
down** (suggests subtasks). See [AI assistant](/user/assistant).
