/**
 * What a component may do when it acts (`ComponentActor`). Components are trusted code, but the
 * easy path must not let one do in a person's name what the person never could, nor what no
 * component should do on its own: membership, roles, sign-in, components and private reads are
 * never on these lists. Each command named here still checks the acting person's own rights.
 */

/** Commands a component may start for a person (or as the assistant on their behalf). */
export const COMPONENT_COMMANDS: Readonly<Record<string, true>> = {
  "task.create": true,
  "task.update": true,
  "task.move": true,
  "task.link": true,
  "comment.create": true,
  "doc.create": true,
  "doc.import": true,
  "doc.rename": true,
  "doc.edit.apply": true,
  "doc.upkeep.apply": true,
  "doc.comment.create": true,
  "doc.mention.link": true,
  "message.post": true,
  "message.edit": true,
  "component.item.create": true,
  "component.item.update": true,
  "component.item.delete": true,
  "component.item.grant": true,
  "component.item.revoke": true,
  "component.item.record": true,
  "component.item.references": true,
  "component.notify": true,
  "component.trail": true,
  "component.delegation.revoke": true,
  "component.delegation.grant": true,
}

/**
 * Commands a component may start as the assistant for a person (`person.assistant()`): what the
 * person's list allows, less access changes (grants, revocations, delegations), deletions,
 * audit entries and edits of what the person already wrote. Text the assistant read can steer
 * it, so nothing it does on its own may widen access or erase or rewrite the person's words.
 */
export const ASSISTANT_COMMANDS: Readonly<Record<string, true>> = {
  "task.create": true,
  "task.update": true,
  "task.move": true,
  "task.link": true,
  "comment.create": true,
  "doc.comment.create": true,
  "doc.create": true,
  "doc.import": true,
  "doc.rename": true,
  "message.post": true,
  "component.item.create": true,
  "component.item.update": true,
  "component.notify": true,
}

/**
 * Commands a component may start as itself, with no person: its own items, its own records, and
 * ending a delegation it holds (the command refuses anyone else's).
 */
export const COMPONENT_SELF_COMMANDS: Readonly<Record<string, true>> = {
  "component.item.create": true,
  "component.item.update": true,
  "component.item.delete": true,
  "component.item.grant": true,
  "component.item.revoke": true,
  "component.item.record": true,
  "component.notify": true,
  "component.trail": true,
  "component.delegation.revoke": true,
}

/**
 * Whether a component acting for `onBehalfOf` (`null`: as itself), as the assistant or not, may
 * start `command`.
 */
export const componentMayRun = (
  onBehalfOf: string | null,
  assistant: boolean,
  command: string,
): boolean =>
  (onBehalfOf === null
    ? COMPONENT_SELF_COMMANDS
    : assistant
      ? ASSISTANT_COMMANDS
      : COMPONENT_COMMANDS
  )[command] === true
