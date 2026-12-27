/**
 * Catalog anchor for the titles and descriptions of core's permissions and built-in roles, which
 * `@audit/application/roles/queries` looks up by id (`permission.<id>.title`, `role.<role>.name`).
 * Like `notify-messages.ts`, never imported and excluded from tsconfig; it exists only for
 * `lingui extract`. Keep it in sync with `@audit/domain/permissions`.
 */
import { msg } from "@lingui/core/macro"

export const permissionMessages = [
  msg({ id: "permission.workspace.settings.title", message: "Workspace settings" }),
  msg({
    id: "permission.workspace.settings.description",
    message: "Change the workspace's name, look, sign-up, security and retention settings.",
  }),
  msg({ id: "permission.members.manage.title", message: "Manage members" }),
  msg({
    id: "permission.members.manage.description",
    message:
      "Change members' roles, deactivate them, sign them out and reset their password or second factor.",
  }),
  msg({ id: "permission.invites.create.title", message: "Invite people" }),
  msg({
    id: "permission.invites.create.description",
    message: "Invite members and guests, when the workspace lets members invite.",
  }),
  msg({ id: "permission.invites.manage.title", message: "Manage invites" }),
  msg({
    id: "permission.invites.manage.description",
    message: "See and revoke every invite, and invite into teams and projects.",
  }),
  msg({ id: "permission.teams.manage.title", message: "Manage teams" }),
  msg({
    id: "permission.teams.manage.description",
    message: "Create and rename teams and change any team's members.",
  }),
  msg({ id: "permission.ai.configure.title", message: "Configure AI" }),
  msg({
    id: "permission.ai.configure.description",
    message: "Set up AI providers, models and who may use the assistant.",
  }),
  msg({ id: "permission.trail.read.title", message: "Read the audit log" }),
  msg({
    id: "permission.trail.read.description",
    message: "See the workspace's audit log and check its integrity.",
  }),
  msg({ id: "permission.projects.create.title", message: "Create projects" }),
  msg({ id: "permission.projects.create.description", message: "Start new projects." }),
  msg({ id: "permission.channels.create_public.title", message: "Create public channels" }),
  msg({
    id: "permission.channels.create_public.description",
    message: "Start channels every member can find and join.",
  }),
  msg({ id: "permission.private.read.title", message: "Read private content" }),
  msg({
    id: "permission.private.read.description",
    message: "Open restricted docs and channels for review; every read is recorded.",
  }),
  msg({ id: "permission.access.override.title", message: "Override access" }),
  msg({
    id: "permission.access.override.description",
    message: "Change who may see a project or item without holding a role on it.",
  }),
  msg({ id: "permission.roles.manage.title", message: "Manage roles" }),
  msg({
    id: "permission.roles.manage.description",
    message: "Create custom roles and give roles to people and teams.",
  }),
  msg({ id: "permission.workspace.transfer.title", message: "Transfer ownership" }),
  msg({
    id: "permission.workspace.transfer.description",
    message: "Hand the workspace to another member.",
  }),
  msg({ id: "permission.workspace.delete.title", message: "Delete the workspace" }),
  msg({
    id: "permission.workspace.delete.description",
    message: "Delete the workspace and everything in it.",
  }),
  msg({ id: "permission.members.delete.title", message: "Delete members" }),
  msg({
    id: "permission.members.delete.description",
    message: "Remove a member for good and anonymise them.",
  }),
  msg({ id: "permission.components.manage.title", message: "Manage components" }),
  msg({
    id: "permission.components.manage.description",
    message: "Install, update, enable and remove components, which run with the server's rights.",
  }),
  msg({ id: "role.owner.name", message: "Owner" }),
  msg({
    id: "role.owner.description",
    message: "Holds every permission, including those only the owner holds.",
  }),
  msg({ id: "role.admin.name", message: "Admin" }),
  msg({
    id: "role.admin.description",
    message: "Runs the workspace: members, teams, settings and roles.",
  }),
  msg({ id: "role.member.name", message: "Member" }),
  msg({
    id: "role.member.description",
    message: "Works in the workspace: creates projects and channels and invites people.",
  }),
  msg({ id: "role.guest.name", message: "Guest" }),
  msg({
    id: "role.guest.description",
    message: "Sees only what is shared with them; never holds workspace-wide roles.",
  }),
]

/**
 * What each permission a component package asks for means, shown to the owner before it runs
 * (`@audit/application/components/consent`, `component.permission.<permission>.title`). Keep in
 * sync with `ComponentPermission` in `@audit/domain/components/manifest`.
 */
export const componentPermissionMessages = [
  msg({
    id: "component.permissions.enforcement",
    message:
      "Permissions are checked by the host API, not a sandbox. Without “Read everything”, “Act as the assistant” or “Contact other servers”, the host refuses those calls; the others describe what the component says it does. Its code runs inside the server and can do anything the server can: install only what you trust as much as the server itself.",
  }),
  msg({ id: "component.permission.members.read.title", message: "Read members" }),
  msg({
    id: "component.permission.members.read.description",
    message: "Reads the names, email addresses and roles of the workspace's members.",
  }),
  msg({ id: "component.permission.content.read.title", message: "Read content" }),
  msg({
    id: "component.permission.content.read.description",
    message: "Reads the projects, tasks, docs, chats and events of the person using it.",
  }),
  msg({ id: "component.permission.content.write.title", message: "Change content" }),
  msg({
    id: "component.permission.content.write.description",
    message: "Creates and changes projects, tasks, docs, chats and events for the person using it.",
  }),
  msg({ id: "component.permission.content.read_all.title", message: "Read everything" }),
  msg({
    id: "component.permission.content.read_all.description",
    message:
      "Reads the text of every item in the workspace, private ones included, and hears when items change, so it can answer each person from what they may read.",
  }),
  msg({ id: "component.permission.assistant.title", message: "Act as the assistant" }),
  msg({
    id: "component.permission.assistant.description",
    message:
      "Makes changes as the AI on a person's behalf. History and the audit log show them as the AI's; it cannot grant access, delete or edit anyone's messages.",
  }),
  msg({ id: "component.permission.network.title", message: "Contact other servers" }),
  msg({
    id: "component.permission.network.description",
    message:
      "Sends requests to servers on the internet, and to private addresses the server's operator listed for it.",
  }),
  msg({ id: "component.permission.secrets.title", message: "Keep secrets" }),
  msg({
    id: "component.permission.secrets.description",
    message: "Stores passwords or tokens for other services, encrypted.",
  }),
  msg({ id: "component.permission.notifications.title", message: "Send notifications" }),
  msg({
    id: "component.permission.notifications.description",
    message: "Sends notifications to members.",
  }),
  msg({ id: "component.permission.media.title", message: "Use camera and microphone" }),
  msg({
    id: "component.permission.media.description",
    message:
      "Uses the camera, microphone or screen sharing in the browser, when a person allows it.",
  }),
]
