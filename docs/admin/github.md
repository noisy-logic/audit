# GitHub

The GitHub component turns addresses of GitHub issues, pull requests, repositories, commits, files,
releases and comments into cards, wherever people write them: chat, docs, tasks and comments. It
only reads from GitHub. It works with github.com and with GitHub Enterprise Server.

It is bundled with the server. The owner installs it under **Admin → Components**; then people
with the **Set up GitHub** permission (owners and admins by default) set it up on its page
(**Set up GitHub** in the command palette, or the component's settings under **Admin**). The page
says it plainly: Audit never writes to GitHub.

## Registering a GitHub App

Audit talks to GitHub as a GitHub App that you register from Audit, without copying keys by hand.

1. On the GitHub page, under **Register a GitHub App**: the host (github.com or one of your
   Enterprise hosts) and the organization that should own the app (recommended, see below), then
   **Register on GitHub**. Without an organization the app belongs to your personal GitHub
   account; the page warns before you go on.
2. Your browser goes to GitHub with the app's settings filled in, through a page of Audit that
   posts them there. Audit's pages may only send forms to Audit itself; that one page, which only
   the admin who started the flow can open in the browser they started it in, may send its form to
   the GitHub host of that flow and nowhere else. Change the name if GitHub says it
   is taken, then create it.
3. GitHub sends you back to Audit, which receives the app's private key, client secret and webhook
   secret. They are stored encrypted with the server's key (`audit rotate-secret` re-encrypts them)
   and are never shown again.
4. Install the app on the accounts whose repositories people link to. GitHub asks you to authorize
   the app on the way; that links your own GitHub account too.

The flow only works for the admin who started it, in the browser they started it in, within 10
minutes. A link someone else started, or one opened twice, is refused.

Each app on the page shows its owner. When a person owns it, a warning says so, what it means, and
links to the app's **Advanced** settings on GitHub where you transfer it.

Let an organization own the app. Whoever owns it on GitHub can create new private keys and client
secrets for it, and so act as Audit towards GitHub. An app owned by your personal account stays
under your control after you leave; an organization's owners can hand it on and take it back. To
move an app to an organization later, transfer it on GitHub under the app's **Advanced** settings.

Each app has its own callback address, `/api/components/github/oauth/callback/<app>` on your Audit
server, filled in by the registration. A sign-in that started for one app is refused at another
app's callback before its code goes anywhere. If you edit the app's settings on GitHub, keep that
address.

The app asks for these permissions, all **read-only**: metadata, contents, issues, pull requests,
checks, commit statuses, and organization members. Members is there so that GitHub tells Audit at
once when someone leaves a repository, team or organization; without it, a person who lost access
could still see a card for up to 10 minutes.

An app is private by default: GitHub lets only its owner account install it. To install one app on
several organizations, register it as public (GitHub then lists it, and anyone could install it on
their own repositories, which Audit ignores until an admin confirms them), or register one app per
organization.

### Installations

An installation counts in Audit only once an admin's own GitHub account reaches it: Audit asks
GitHub, with that admin's token, which installations they can see. An address GitHub sends back
after installing can be forged, so it is never trusted on its own.

- **Install on an account** takes you to GitHub to install the app; back on the page the
  installation is confirmed with your own account.
- Installations made on GitHub directly (for example by an organization owner) appear as
  **Waiting for confirmation**; **Confirm** them on the GitHub page.
- Installations on accounts outside **Organizations and accounts allowed** are refused.
- **Remove** forgets an installation in Audit and deletes the cards it fetched at once; cards of
  public repositories are fetched again through another installation, if there is one. To
  uninstall the app, do it on GitHub as well. Uninstalling it on GitHub does the same in Audit.
- Narrowing **Organizations and accounts allowed** later stops using installations on accounts it
  no longer allows, without removing them.
- Removing an app forgets its keys, its installations and everyone's linked accounts; delete it on
  GitHub too.

### GitHub Enterprise Server

Add the host name under **GitHub Enterprise Server hosts** first (one per line). The server connects
to it only at public addresses, so that nobody can make it reach machines inside your network. If
your Enterprise Server is on your own network, the operator lists it in `GITHUB_PRIVATE_HOSTS` (see
the [configuration reference](../configuration.md)).

Audit follows a redirect or the next page of an answer only on that host's own API, with the same
scheme and port, and reads an answer only up to 8 MB (26 MB for a delivery read back from the
delivery log). Removing a host from the list stops its apps at once: its addresses stay plain
links, and Audit reads nothing more from it.

## How events arrive

GitHub tells Audit when something changes, and cards are fetched again. The GitHub page shows which
way is in use for each app, and whether it works:

- **Webhooks**: GitHub reaches the server. Each delivery is checked against the webhook secret over
  its exact bytes, handled once even when GitHub sends it again, and handled in the background. A
  delivery without a well-formed signature is refused before its body is read. Each server reads
  at most four deliveries at a time; one beyond that is refused, and the delivery log brings it in.
- **Delivery log**: GitHub cannot reach the server (an intranet, a firewall). Every minute Audit
  reads the app's delivery log from GitHub and takes the deliveries it missed. Nothing needs to be
  opened to the internet. This also makes up for a delivery lost on the way when webhooks work.
- **Polling**: neither works. Every minute Audit asks GitHub for changes to the repositories that
  cards and tracked items point at, with conditional requests that cost nothing while nothing
  changed. Cards are then reused for one minute instead of a day.

Audit never trusts the order or the content of an event: it only learns what to fetch again.

**Show deliveries** under an app lists its latest 50 deliveries: the event, when and how it arrived
(webhook or delivery log), and whether it was handled, waits, or keeps failing with GitHub's error.

A delivery Audit cannot handle (GitHub failing, its limit spent) is tried again half a minute later,
then less and less often, while the deliveries behind it go on. Deliveries that can take access away
(repository, membership and installation events) are never given up. A repository event closes the
repository in Audit before GitHub is asked: until GitHub confirms it is still public, its cards
show only to people whose own account reads it. Public repositories are also checked again every
hour, so one made private without an event reaching Audit stops showing then.

## Settings

| Setting                            | What it does                                                            |
| ---------------------------------- | ----------------------------------------------------------------------- |
| GitHub Enterprise Server hosts     | Hosts whose addresses become cards, besides github.com.                 |
| Organizations and accounts allowed | Installations and new apps only on these accounts. Empty allows any.    |
| Who may connect a GitHub account   | Everyone (guests too), members (the default) or owners and admins only. |

Settings apply to what exists, not only to what comes next. A person who may no longer connect (the
setting changed, or they became a guest) keeps the link, but Audit no longer uses it: they see
private cards again only if the setting allows them once more. Only people who may connect see the
apps' ids, which are part of their webhook addresses.

## Who sees what

A card is shown to a person only when they may see both the place it is written in (the message,
doc or task) and the GitHub thing:

- **Public repository**: everyone who can read the place, with or without a GitHub account.
- **Private or internal repository**: only people who linked their own GitHub account, may still
  connect one, and whose account can read that repository. Others see the plain address; people
  without a linked account who may connect one are offered to.

Whether a person may see a card is decided before anything of it is fetched: from what Audit knows
to be public, and otherwise with the person's own token alone. Only then is the content fetched,
with the installation's token, and cached once for everyone. A person's answer is kept for at most
10 minutes in all, Audit's own caches together, and for one minute when no events about that
repository arrive: in polling mode, for an app whose events fail while another's work, and for a
repository outside every installation. Membership, repository and installation events drop those
answers at once, also ones GitHub was giving at that moment. When anything fails, the card is
hidden, and nothing of that answer is kept: only GitHub saying that something does not exist is
remembered.

GitHub limits how much each installation and each person may ask, separately for its REST API, its
GraphQL API and search. When one is spent, Audit asks nothing that counts against it until
the time GitHub gave, and cards it fetched before keep showing; cards never fetched show once the
limit resets. A person who spent their search limit can still see cards.

A private item and one that does not exist look the same to someone who cannot see them: the same
answer (the plain address, or the offer to connect an account), at the same cost. People without a
linked account get the offer to connect for every repository Audit does not know to be public,
without GitHub being asked; Audit looks such a repository up in the background, and if it is public
its cards appear a moment later. Keys stored with messages and docs name a repository by its id only
once it is known to be public; others keep the name that was written.

### What a private card reveals, and to whom

- **The address** someone wrote is part of the message or doc: everyone who can read it sees it, as
  they would without the component. It shows the owner, the repository name and the number.
- **The card** (title, state, labels, people, checks, review) goes only to people whose own GitHub
  account can read the repository at that moment.
- Audit keeps the card's content only in the component's own cache. Messages, docs, tasks, search,
  notifications, exports, the audit log and backlinks hold the address and a key, never the title
  or the state, with two exceptions on tasks that track an item (see below): an automatic move
  shows that the item was closed or reopened, and the title and assignees of a private item follow
  only once the person who tracks it agreed, for that item.
- Backlinks ("where is this issue mentioned") list the places a person can read, whoever can see the
  card.

## Linked accounts

Each person links their own GitHub account. Their token is encrypted for them alone and renewed
automatically. It is revoked at GitHub when they disconnect, when they are deactivated or deleted,
and Audit forgets it when they revoke the app on GitHub. A revocation GitHub cannot take at that
moment is tried again every minute until it succeeds. One GitHub account links to one person.

Each token is kept twice, both encrypted with the server's key. The person's own copy is the one
Audit uses; it is sealed for that person alone and cannot be read while they are deactivated, and
it is deleted with them. A second copy, sealed for the component, exists only so that Audit can
still revoke the grant at GitHub after the person was deactivated or deleted, or when GitHub could
not be reached on disconnect; it is deleted as soon as the grant is revoked. `audit rotate-secret`
re-encrypts both.

## Tasks that track issues and pull requests

Project managers choose, in the project's GitHub settings, what tracked items change: moving the
task when an item is closed or merged (to a column picked from the project's boards, or the first
done column), moving it back
when reopened, waiting until every item is finished, and whether the title and assignees follow the
first item. For an item of a private repository, the title and assignees follow only once the
person who tracks it turned on **Share its title and assignees with the task** for that item, under
a sentence that says how many people can see the task; it is off by default and a manager cannot
turn it on for them. Nothing else of the item is shared: someone who cannot see it gets, from the
task's section, its card's sign and every other answer, only that the task tracks an item, by an
id of its own, never its address, title or state. By default only the moves on close and reopen are on. If the chosen column
is deleted or changes category, the first column of its former category is used; if the board has
none, tracking pauses with that reason.

Tasks' cards on the board, in My tasks and in the task list show the state of what they track. The
app asks the component only for the cards on screen, at most 100 tasks at a time, and each person
gets only the states of items they may see.

Changes are made by the component on behalf of the person who added the item, through a delegation
they give when they first track something; they can revoke it like any other. Automatic moves show
everyone who sees the task that the item was closed or reopened.
