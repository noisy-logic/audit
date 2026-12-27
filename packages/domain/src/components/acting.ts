/**
 * What a component may do when it acts (`ComponentActor`). Components are trusted code, but the
 * easy path must not let one do in a person's name what the person never could, nor what no
 * component should do on its own: membership, roles, sign-in, components and private reads are
 * never on these lists. Each command named here still checks the acting person's own rights.
 */

/** Commands a component may start for a person (or for the AI on their behalf). */
export const COMPONENT_COMMANDS: Readonly<Record<string, true>> = {
  "task.create": true,
  "task.update": true,
  "task.move": true,
  "comment.create": true,
  "doc.create": true,
  "doc.import": true,
  "doc.rename": true,
  "message.post": true,
  "message.edit": true,
  "component.item.create": true,
  "component.item.update": true,
  "component.item.delete": true,
  "component.item.grant": true,
  "component.item.revoke": true,
  "component.item.record": true,
  "component.notify": true,
  "component.trail": true,
  "component.delegation.grant": true,
}

/** Commands a component may start as itself, with no person: its own items, its own records. */
export const COMPONENT_SELF_COMMANDS: Readonly<Record<string, true>> = {
  "component.item.create": true,
  "component.item.update": true,
  "component.item.delete": true,
  "component.item.grant": true,
  "component.item.revoke": true,
  "component.item.record": true,
  "component.notify": true,
  "component.trail": true,
}

/** Whether a component acting for `onBehalfOf` (`null`: as itself) may start `command`. */
export const componentMayRun = (onBehalfOf: string | null, command: string): boolean =>
  (onBehalfOf === null ? COMPONENT_SELF_COMMANDS : COMPONENT_COMMANDS)[command] === true
