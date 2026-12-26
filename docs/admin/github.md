# GitHub

The GitHub component turns addresses of GitHub issues, pull requests, repositories, commits, files,
releases and comments into cards, wherever people write them: chat, docs, tasks and comments. It
only reads from GitHub. It works with github.com and with GitHub Enterprise Server.

It is bundled with the server. The owner installs it under **Admin → Components**; then people
with the **Set up GitHub** permission (owners and admins by default) set it up on its page.

## Registering a GitHub App

Audit talks to GitHub as a GitHub App that you register from Audit, without copying keys by hand.

1. On the GitHub page, choose **Register an app**: the host (github.com or one of your Enterprise
   hosts) and, optionally, the organization that should own the app. Without an organization the
   app belongs to your personal GitHub account.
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

- Installations made on GitHub directly (for example by an organization owner) appear as
  **pending**; confirm them on the GitHub page.
- Installations on accounts outside **Organizations and accounts allowed** are refused.
- **Remove** forgets an installation in Audit: its private repositories stop showing cards. To
  uninstall the app, do it on GitHub as well.
- Removing an app forgets its keys, its installations and everyone's linked accounts; delete it on
  GitHub too.

### GitHub Enterprise Server

Add the host name under **GitHub Enterprise Server hosts** first (one per line). The server connects
to it only at public addresses, so that nobody can make it reach machines inside your network. If
your Enterprise Server is on your own network, the operator lists it in `GITHUB_PRIVATE_HOSTS` (see
the [configuration reference](../configuration.md)).

## How events arrive

GitHub tells Audit when something changes, and cards are fetched again. The GitHub page shows which
way is in use for each app, and whether it works:

- **Webhooks**: GitHub reaches the server. Each delivery is checked against the webhook secret over
  its exact bytes, handled once even when GitHub sends it again, and handled in the background.
- **Delivery log**: GitHub cannot reach the server (an intranet, a firewall). Every minute Audit
  reads the app's delivery log from GitHub and takes the deliveries it missed. Nothing needs to be
  opened to the internet. This also makes up for a delivery lost on the way when webhooks work.
- **Polling**: neither works. Every minute Audit asks GitHub for changes to the repositories that
  cards point at, with conditional requests that cost nothing while nothing changed. Cards are then
  reused for one minute instead of a day.

Audit never trusts the order or the content of an event: it only learns what to fetch again.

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

## Who sees what

A card is shown to a person only when they may see both the place it is written in (the message,
doc or task) and the GitHub thing:

- **Public repository**: everyone who can read the place, with or without a GitHub account.
- **Private or internal repository**: only people who linked their own GitHub account and whose
  account can read that repository. Others see the plain address; people without a linked account
  are offered to connect one.

Whether a person may see a card is decided before anything of it is fetched: from what Audit knows
to be public, and otherwise with the person's own token alone. Only then is the content fetched,
with the installation's token, and cached once for everyone. A person's answer is kept for at most
10 minutes in all, Audit's own caches together, and for one minute when no events about that
repository arrive: in polling mode, for an app whose events fail while another's work, and for a
repository outside every installation. Membership, repository and installation events drop those
answers at once, also ones GitHub was giving at that moment. When anything fails, the card is
hidden.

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
  or the state.
- Backlinks ("where is this issue mentioned") list the places a person can read, whoever can see the
  card.

## Linked accounts

Each person links their own GitHub account. Their token is encrypted for them alone and renewed
automatically. It is revoked at GitHub when they disconnect, when they are deactivated or deleted,
and Audit forgets it when they revoke the app on GitHub. One GitHub account links to one person.

Each token is kept twice, both encrypted with the server's key. The person's own copy is the one
Audit uses; it is sealed for that person alone and cannot be read while they are deactivated, and
it is deleted with them. A second copy, sealed for the component, exists only so that Audit can
still revoke the grant at GitHub after the person was deactivated or deleted; it is deleted as
soon as the grant is revoked, and on disconnect. `audit rotate-secret` re-encrypts both.
