/**
 * The closed catalogue of what a component may hook into: before-hooks that see a proposed change
 * and may change its content or refuse it, value transformers, and the app's domain events. A
 * name outside these lists is refused in a manifest. Adding a name is part of the component API's
 * contract, like a database change (decision 0004).
 */

/**
 * Before-hooks, by name. Each runs on the outermost command only, after its first permission
 * check and before its transaction, within `BEFORE_HOOK_MS`.
 */
export const BEFORE_HOOKS = [
  "message.beforeCreate",
  "message.beforeUpdate",
  "task.beforeCreate",
  "task.beforeUpdate",
  "doc.beforeCreate",
  "doc.beforeUpdate",
  "file.beforeStore",
  "invite.beforeCreate",
  /** Reserved for the auth provider contract; no command runs it yet. */
  "auth.beforeSignIn",
] as const
export type BeforeHookName = (typeof BEFORE_HOOKS)[number]

/** Value transformers: a value in, the same kind of value out, never a refusal. */
export const TRANSFORMERS = ["search.results"] as const
export type TransformerName = (typeof TRANSFORMERS)[number]

/**
 * What a hook that throws or runs out of time means. `skip`: the change goes on as if the hook
 * had not run (content hooks: a broken component must not stop people writing). `refuse`: the
 * change is refused (who may join the workspace or sign in must never be decided by default).
 */
export const hookFailurePolicy = (name: BeforeHookName): "skip" | "refuse" =>
  name === "invite.beforeCreate" || name === "auth.beforeSignIn" ? "refuse" : "skip"

/** How long one before-hook handler may take. */
export const BEFORE_HOOK_MS = 2_000

/** The app's domain events a component may subscribe to, by their `_tag`. */
export const SUBSCRIBABLE_EVENTS = [
  "MembersChanged",
  "InvitesChanged",
  "TeamsChanged",
  "RolesChanged",
  "WorkspaceUpdated",
  "ProfileUpdated",
  "BacklinksChanged",
  "TagsChanged",
  "ProjectChanged",
  "BoardChanged",
  "TaskChanged",
  "CommentChanged",
  "DocChanged",
  "ChannelChanged",
  "MessageChanged",
  "EventChanged",
  "CalendarChanged",
  "ComponentsChanged",
] as const
export type SubscribableEvent = (typeof SUBSCRIBABLE_EVENTS)[number]

/**
 * A component's own event as others subscribe to it: `<component id>:<name>`, the name lowercase
 * letters, digits and `_`, optionally in two parts.
 */
export const COMPONENT_EVENT =
  /^[a-z][a-z0-9-]{0,39}:[a-z][a-z0-9_]{0,39}(?:\.[a-z][a-z0-9_]{0,39})?$/

/** Whether a component may subscribe to `type`: a domain event or another component's event. */
export const isSubscribableEvent = (type: string): boolean =>
  (SUBSCRIBABLE_EVENTS as ReadonlyArray<string>).includes(type) || COMPONENT_EVENT.test(type)

type MemberRole = "owner" | "admin" | "member" | "guest"

/**
 * What each before-hook sees (`input`) and may answer (`result`): the editable fields only. Ids,
 * the actor and anything else stay as they were, and the command checks the answer again.
 */
export interface BeforeHookPayloads {
  /**
   * A message's `markdown` is lossless: a link or mention carries an `<!--audit:…-->` comment
   * naming its target. Keep the comments to keep the targets.
   */
  readonly "message.beforeCreate": {
    readonly input: { readonly channelId: string; readonly markdown: string }
    readonly result: { readonly markdown: string }
  }
  readonly "message.beforeUpdate": {
    readonly input: { readonly messageId: string; readonly markdown: string }
    readonly result: { readonly markdown: string }
  }
  readonly "task.beforeCreate": {
    readonly input: { readonly boardId: string; readonly title: string }
    readonly result: { readonly title: string }
  }
  readonly "task.beforeUpdate": {
    readonly input: { readonly taskId: string; readonly title: string | null }
    readonly result: { readonly title: string | null }
  }
  readonly "doc.beforeCreate": {
    readonly input: { readonly parentId: string; readonly title: string }
    readonly result: { readonly title: string }
  }
  readonly "doc.beforeUpdate": {
    readonly input: { readonly docId: string; readonly title: string }
    readonly result: { readonly title: string }
  }
  readonly "file.beforeStore": {
    readonly input: { readonly name: string; readonly type: string; readonly size: number }
    readonly result: { readonly name: string }
  }
  readonly "invite.beforeCreate": {
    readonly input: { readonly email: string; readonly role: MemberRole }
    readonly result: Readonly<Record<string, never>>
  }
  readonly "auth.beforeSignIn": {
    readonly input: { readonly email: string }
    readonly result: Readonly<Record<string, never>>
  }
}

/** The values each transformer passes through. */
export interface TransformerValues {
  /**
   * A page of full search hits, which the transformer may reorder or drop: it cannot add one, and
   * a changed `title` or `type` is not shown (core renders each hit from its own row).
   */
  readonly "search.results": ReadonlyArray<{
    readonly itemId: string
    readonly type: string
    readonly title: string
  }>
}
