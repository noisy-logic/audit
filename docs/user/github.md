# GitHub

When your workspace uses the GitHub component, an address of a GitHub issue, pull request,
repository, commit, file (with its lines), release or comment becomes a card wherever you write it:
in chat, docs, tasks and comments. Audit only reads from GitHub; it never changes anything there.

## What a card shows

- **Issues**: title, number, open or closed (as completed or as not planned), labels, author and
  assignees, when it changed.
- **Pull requests**: the same, plus draft or merged, whether checks pass and the review state.
- **Repositories, commits, releases, files and comments**: their name or first line, and what
  matters for each, such as a file's lines or a commit's checks.

Cards follow GitHub: when an issue is closed or a pull request merged, the cards open on your screen
change by themselves. A renamed or transferred repository, or an issue moved to another repository,
keeps its cards.

## Connecting your GitHub account

Cards of public repositories show to everyone. To see cards of private repositories, connect your
own GitHub account: when a card says **Connect GitHub to see this**, follow it and authorize the app
on GitHub.

- You see a private card only when your own GitHub account can read that repository. If you lose
  access on GitHub, the card turns back into a plain address.
- Other people see what their own access allows. Someone who cannot read the repository sees only
  the address that was written, never the title or the state, unless you track the item on a task
  and agree to share its title and assignees there (see below).
- Your token is encrypted for you alone. Disconnecting revokes it at GitHub; if GitHub cannot be
  reached then, Audit tries again until it can.

Your workspace decides who may connect an account; guests cannot by default. If the workspace no
longer lets you connect one, your linked account stays but is not used until it does again.

## Finding an issue to link

The link picker in the editor searches issues and pull requests by title, among the ones your own
GitHub account can see on the accounts where the app is installed.

## Tasks that track issues and pull requests

A task can track one or more issues or pull requests, each added by its address. You can add only
items your own GitHub account sees, on tasks you may move. A task tracks at most 20 items, and one
person at most 500.

From then on the task follows them, as your project's managers chose in the project's GitHub
settings:

- When an item is closed or merged, the task moves to the chosen column, or to the first column of
  the done category. When it is reopened, the task moves back to where it was. This is the default.
- Optionally, only once every tracked item is finished.
- Optionally, the task's title and assignees follow the first item. Assignees are the item's
  assignees who linked their GitHub account and can see the task; people assigned in Audit who
  never linked one stay assigned. For an item of a private repository this happens only once the
  person who added it agrees, for that item: before asking, Audit shows them who can see the task,
  because the title then reaches all of them, and the task's history, search and exports. They can
  take it back at any time; what was already written stays.

These changes are made by the GitHub component on behalf of the person who added the item, and
appear so in the task's history. If you move the task yourself after an item changed, your move
stands until the item changes again.

Tracking pauses, and the task says why, when the person who added an item can no longer see its
repository or the task, disconnects GitHub or may no longer connect it, revokes the delegation, or
is deactivated. It resumes once they can again, and then acts on what changed meanwhile.

Everyone who can see the task sees it move. An automatic move therefore tells them that the item
was closed or reopened, even when they cannot see the item itself.

An issue or pull request that names the task (such as `engineering#142`) is offered on the task as a
suggestion, to people who can see it. It is never tracked unless someone adds it.
