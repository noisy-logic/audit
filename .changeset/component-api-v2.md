---
"@audit/server": major
---

Components use manifest version 2: dependencies between components with version ranges, item types, permissions and roles, hooks, durable events, jobs, operator commands and settings forms are declared in `audit-component.json`, and a component whose code registers anything else does not start. Packages with manifest version 1 are refused; install their version 2 package (Mail 0.2.0). A component whose required service is missing is shown as blocked. The audit log names the component when one acts for a person. New: `audit component <id> <command>`.
