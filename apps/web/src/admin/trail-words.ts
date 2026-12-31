/**
 * The audit log in words: what was done ("Signed in", "Task created") and what it was done to (a
 * person's or a project's name, a title the entry kept), instead of ids.
 */
import type { TrailEvent } from "@audit/domain/trail/schema"
import { t } from "@lingui/core/macro"
import { typeLabelOne } from "../search/search-labels.ts"

/** The actions met most, in words. */
const named = (): Readonly<Record<string, string>> => ({
  "auth.signed_in": t`Signed in`,
  "auth.signed_out": t`Signed out`,
  "auth.sign_in_failed": t`Sign-in failed`,
  "auth.reauthentication_failed": t`Confirmation failed`,
  "auth.password_reset": t`Password reset`,
  "auth.identity_linked": t`Sign-in linked`,
  "auth.identity_unlinked": t`Sign-in removed`,
  "auth.identity_link_confirmed": t`Sign-in confirmed`,
  "auth.session_revoked": t`Signed out by an admin`,
  "auth.sessions_revoked": t`Signed out everywhere`,
  "auth.provider_switched": t`Sign-in provider changed`,
  "auth.recovery_link_created": t`Recovery link created`,
  "auth.recovery_used": t`Recovery link used`,
  "member.password_reset_link_created": t`Password reset link created`,
  "member.role_changed": t`Role changed`,
  "member.deactivated": t`Member deactivated`,
  "member.reactivated": t`Member reactivated`,
  "member.two_factor_reset": t`Two-factor reset`,
  "invite.created": t`Invite created`,
  "invite.revoked": t`Invite revoked`,
  "invite.accepted": t`Invite accepted`,
  "signup.approve": t`Sign-up approved`,
  "signup.reject": t`Sign-up rejected`,
  "workspace.setup": t`Workspace set up`,
  "workspace.updated": t`Workspace settings changed`,
  "workspace.branding_updated": t`Branding changed`,
  "profile.updated": t`Profile changed`,
  "project.created": t`Project created`,
  "project.updated": t`Project changed`,
  "project.archived": t`Project archived`,
  "project.deleted": t`Project deleted`,
  "task.create": t`Task created`,
  "task.updated": t`Task changed`,
  "task.moved": t`Task moved`,
  "task.delete": t`Task deleted`,
  "tasks.remind_due_soon": t`Due-soon reminders sent`,
  "tasks.remind_overdue": t`Overdue reminders sent`,
  "doc.create": t`Doc created`,
  "doc.delete": t`Doc deleted`,
  "doc.restore": t`Doc restored`,
  "doc.verify": t`Doc verified`,
  "doc.review": t`Review requested`,
  "doc.properties": t`Doc properties changed`,
  "admin.access_inspected": t`Access reviewed`,
  "role.created": t`Role created`,
  "role.updated": t`Role changed`,
  "role.deleted": t`Role deleted`,
  "role.assigned": t`Role given`,
  "role.unassigned": t`Role taken away`,
  "team.created": t`Team created`,
  "team.updated": t`Team changed`,
  "team.member_removed": t`Removed from a team`,
})

/** An order's verb as done: `create` → `created`. */
const DONE: Readonly<Record<string, string>> = {
  create: "created",
  update: "changed",
  updated: "changed",
  delete: "deleted",
  restore: "restored",
  rename: "renamed",
  archive: "archived",
  join: "joined",
  leave: "left",
  grant: "granted",
  revoke: "revoked",
  approve: "approved",
  reject: "rejected",
  move: "moved",
  assign: "assigned",
  restrict: "restricted",
  start: "started",
  import: "imported",
  verify: "verified",
  save: "saved",
  unarchive: "unarchived",
  notify: "notified",
  link: "linked",
}

/** Subjects the entity column already names: the action needs only its verb. */
const IMPLIED: Readonly<Record<string, true>> = { auth: true, member: true }

/**
 * An action in words; one not in the list reads from its id ("board.renamed" → "Board renamed").
 * A component's own action reads without its prefix: "component.calendar.event.created" → "Event
 * created", "component.item.create" → "Item created".
 */
export const actionWords = (action: string): string => {
  const known = named()[action]
  if (known !== undefined) return known
  const parts = action.split(".")
  const own = parts[0] === "component" && parts.length > 2
  const [subject = "", ...rest] = own ? parts.slice(parts.length > 3 ? 2 : 1) : parts
  const words = [
    ...(IMPLIED[subject] === true || rest.length === 0 ? [] : [subject]),
    ...(rest.length === 0 ? [subject] : rest).flatMap((part) => part.split("_")),
  ]
  const last = words.at(-1) ?? ""
  const sentence = [...words.slice(0, -1), DONE[last] ?? last].join(" ")
  return sentence.charAt(0).toUpperCase() + sentence.slice(1)
}

/** An action's id as the server writes it (`auth.signed_in`, a component's `calendar.event.create`). */
const ACTION_ID = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/i

/**
 * The actions the Action filter offers, by the words the table shows (the value is the id): the
 * ones named here and those `seen` on the page. An id typed as it is (a component's own action)
 * is offered first, so Enter takes it.
 */
export const actionOptions = (
  typed: string,
  seen: Iterable<string>,
): ReadonlyArray<{ value: string; label: string; description: string }> => {
  const ids = new Set([...Object.keys(named()), ...seen])
  const raw = typed.trim()
  const asId = ACTION_ID.test(raw) ? raw : undefined
  const options = [...ids]
    .filter((id) => id !== asId)
    .map((id) => ({ value: id, label: actionWords(id), description: id }))
    .toSorted((a, b) => a.label.localeCompare(b.label))
  return asId === undefined
    ? options
    : [{ value: asId, label: asId, description: actionWords(asId) }, ...options]
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined

/**
 * What an entry was done to, by name: a person or a project by theirs, anything else by a title or
 * name the entry kept, else by its kind alone. An entry about no stored thing names what its
 * details do: a component (by its name while installed, else its id), the address of an invite or
 * of a failed sign-in.
 */
export const entityWords = (
  event: TrailEvent,
  names: {
    person: (id: string) => string | undefined
    project: (id: string) => string | undefined
    component: (id: string) => string | undefined
  },
): string | undefined => {
  const details = event.meta.details ?? {}
  if (event.entityId === null) {
    const component = text(details["componentId"])
    if (component !== undefined)
      return `${t`Component`}: ${names.component(component) ?? component}`
    const email = text(details["email"])
    if (email === undefined) return undefined
    return event.action.startsWith("invite.") ? `${t`Invite`}: ${email}` : email
  }
  if (event.entityType === "user") return names.person(event.entityId) ?? t`A former member`
  if (event.entityType === "project") {
    const project = names.project(event.entityId)
    if (project !== undefined) return project
  }
  const kept =
    text(details["title"]) ??
    text(details["name"]) ??
    text(event.diff?.["title"]?.[1]) ??
    text(event.diff?.["name"]?.[1])
  const kind = kindWords(event.entityType ?? "")
  if (kept !== undefined) return kind === "" ? kept : `${kind}: ${kept}`
  // A kind with no name for people ("entity") says nothing: the column shows none.
  return kind === "" ? undefined : kind
}

/** The kind of a thing in words: search's kinds, and those of the workspace and the calendar. */
export const kindWords = (type: string): string =>
  typeLabelOne(type) ||
  ({ space: t`Workspace`, calendar: t`Calendar`, event: t`Event` } as Record<string, string>)[
    type
  ] ||
  ""
