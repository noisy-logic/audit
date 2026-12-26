---
"@audit/server": major
---

Components use manifest version 2: dependencies between components with version ranges, item types, permissions and roles, hooks, durable events, jobs, operator commands and settings forms are declared in `audit-component.json`, and a component whose code registers anything else does not start. Packages with manifest version 1 are refused; install their version 2 package (Mail 0.2.0). A component whose required service is missing is shown as blocked. The audit log names the component when one acts for a person. New: `audit component <id> <command>`.

A component stops and shows as blocked, with the reason, while a service it requires is disabled, uninstalled or failed to update, and starts again once it is back. People can list and revoke what they let components do in their name (`GET /api/delegations`, `POST /api/delegations/:id/revoke`), and their export includes what a component or the assistant did for them. Links in docs and messages may point at a component's items.
