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
  the address that was written, never the title or the state.
- Your token is encrypted for you alone. Disconnecting revokes it at GitHub; if GitHub cannot be
  reached then, Audit tries again until it can.

Your workspace decides who may connect an account; guests cannot by default. If the workspace no
longer lets you connect one, your linked account stays but is not used until it does again.

## Finding an issue to link

The link picker in the editor searches issues and pull requests by title, among the ones your own
GitHub account can see on the accounts where the app is installed.
