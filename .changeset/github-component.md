---
"@audit/component-github": minor
---

Adds the GitHub component, bundled with the server. Admins register a GitHub App from Audit (github.com or GitHub Enterprise Server, personal or organization) without copying keys, install it on the accounts they use, and the addresses of issues, pull requests, repositories, commits, files, releases and comments become cards in chat, docs, tasks and comments. It only reads from GitHub. A card of a private repository shows only to people whose own linked GitHub account can read it; others see the plain address. When GitHub cannot reach the server, events are read from the app's delivery log, or the linked repositories are polled; the setup page shows which. Enterprise Server hosts on the server's own network need `GITHUB_PRIVATE_HOSTS`. Exports of a person's data now include components' rows with dates and large numbers. See the admin and user guides' GitHub pages.
