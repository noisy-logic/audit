---
"@audit/server": minor
---

Roles: workspace rights are now permissions, and the owner and admins can make custom roles and give them to people or teams, workspace-wide or on one project (`/api/roles`, `/api/role-assignments`, `/api/permissions`). Components can bring their own permissions and roles; they do nothing while the component is disabled and go when it is purged. Nobody can give a permission they do not hold, and acting on a member needs every permission they hold. `GET /api/members/<id>/permissions` explains where each of a member's permissions comes from, and `/api/me` now lists the signed-in person's own. Upgraded workspaces keep exactly the rights they had; the owner and admins also get the new `roles.manage`. The `admins` two-factor policy now also covers members a role gives an admin permission.
