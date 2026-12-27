# GitHub

When your workspace uses the GitHub component, an address of a GitHub issue, pull request,
repository, commit, file (with its lines), release or comment becomes a card wherever you write it:
in chat, docs, tasks and comments. Audit only reads from GitHub; it never changes anything there.

## What a card shows

- **Issues**: title, repository and number, open or closed (as completed or as not planned),
  labels, assignees, how many comments, when it changed.
- **Pull requests**: the same, plus draft, open, merged or closed, whether checks pass, the review
  state and its size (lines added and removed, files changed).
- **Repositories**: name, description, language, stars, public or private.
- **Commits, releases, files and comments**: their name or first line, and what matters for each,
  such as a file's lines or a commit's checks.

Under a task's description or a doc a card is full size; in a comment or a message it is one compact
row. A card with many labels shows the first six and how many more. **Create task** on an issue's or
pull request's card makes a task in a project you choose that tracks the item; its title is the
card's unless you change it, and everyone who can see the project reads it.

A GitHub address you may not see shows a plain line, **Link on GitHub**, that says nothing about
it: the same whether it does not exist or is private. When connecting your account could help, the
line offers **Connect your GitHub account** instead.

Cards follow GitHub: when an issue is closed or a pull request merged, the cards open on your screen
change by themselves. A renamed or transferred repository, or an issue moved to another repository,
keeps its cards.

## Connecting your GitHub account

Cards of public repositories show to everyone. To see cards of private repositories, connect your
own GitHub account: follow **Connect your GitHub account** on a card, or open **Settings → GitHub**
(also **Connect your GitHub account** in the command palette), and authorize the app on GitHub.
The same place shows which account is linked, since when, whether Audit uses it, and **Disconnect**.

- You see a private card only when your own GitHub account can read that repository. If you lose
  access on GitHub, the card turns back into a plain address.
- Other people see what their own access allows. Someone who cannot read the repository sees only
  the address that was written, never the title or the state, unless you track the item on a task
  and turn on sharing its title and assignees there (see below).
- Your token is encrypted for you alone. Disconnecting revokes it at GitHub; if GitHub cannot be
  reached then, Audit tries again until it can.

Your workspace decides who may connect an account; guests cannot by default. If the workspace no
longer lets you connect one, your linked account stays but is not used until it does again.

## Finding an issue to link

The link picker in the editor, **Find GitHub issues and pull requests** in the command palette, and
the GitHub section of a task search issues and pull requests by title, among the ones your own
GitHub account can see on the accounts where the app is installed. Pasting an address works too.

## Tasks that track issues and pull requests

A task can track one or more issues or pull requests. In the task's **GitHub** section, paste an
item's address or search for it by words, then choose **Track**; the cross beside an item stops
tracking it. You can add only items your own GitHub account sees, on tasks you may move. A task
tracks at most 20 items, and one person at most 500. Each tracked item shows its state, and changes
on GitHub show at once. Someone who cannot see an item reads only **An item you cannot see on
GitHub**: not its address, title or state.

The task's card on the board, in My tasks and in the task list carries a small sign of what it
tracks, read out by screen readers and shown on hover in the list: the issue's or pull request's
state (open, closed, merged, closed without merging), how many of several items are still open, or
that tracking is paused. Each state has its own icon. You see the sign only for items you may see
yourself.

From then on the task follows them, as your project's managers chose in the project's GitHub
settings:

- When an item is closed or merged, the task moves to the chosen column, or to the first column of
  the done category. When it is reopened, the task moves back to where it was. This is the default.
- Optionally, only once every tracked item is finished.
- Optionally, the task's title and assignees follow the first item. Assignees are the item's
  assignees who linked their GitHub account and can see the task; people assigned in Audit who
  never linked one stay assigned. For an item of a private repository this happens only once the
  person who added it turns on **Share its title and assignees with the task** under that item in
  the GitHub section. It is off by default, and only they see the switch; the sentence under it
  says how many people can see the task, because the title then reaches all of them, and the task's
  history, search and exports. Nothing else of the item is shared. They can turn it off at any time;
  what was already written stays.

These changes are made by the GitHub component on behalf of the person who added the item, and
appear so in the task's history. If you move the task yourself after an item changed, your move
stands until the item changes again.

Tracking pauses, and the GitHub section says why, when the person who added an item can no longer see its
repository or the task, disconnects GitHub or may no longer connect it, revokes the delegation, or
is deactivated. It resumes once they can again, and then acts on what changed meanwhile.

Everyone who can see the task sees it move. An automatic move therefore tells them that the item
was closed or reopened, even when they cannot see the item itself.

An issue or pull request that names the task (such as `engineering#142`) is offered on the task as a
suggestion, to people who can see it. It is never tracked unless someone adds it.
