/**
 * A component's own items: rows in core's `entities` of its registered types, so access, links,
 * search, history and retention work as for core's. Created, changed, shared and removed through
 * commands like core's, as the person the component acts for (who needs the role core would ask
 * of them) or as the component itself, which may only touch its own types.
 */
import { CurrentActor, type ComponentActor } from "@audit/domain/actor"
import { componentEntityType } from "@audit/domain/entity"
import { Forbidden, NotFound, ValidationError } from "@audit/domain/errors"
import { EntityId, UserId } from "@audit/domain/ids"
import type { ResourceAction } from "@audit/domain/permissions"
import { ResourceRole } from "@audit/domain/roles"
import { Effect, Schema } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { createEntity, softDeleteTree, touchEntity } from "../entities.ts"
import { record } from "../trail.ts"
import { ComponentData, type ComponentItemRow, type ItemPrincipal } from "./ports.ts"

const Title = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(500),
)

const Principal = Schema.Union([
  Schema.Struct({ userId: UserId }),
  Schema.Struct({ teamId: Schema.String }),
])

/** The component acting now; every item command is a component's. */
const actingComponent = (action: string) =>
  Effect.gen(function* () {
    const actor = yield* CurrentActor
    if (actor._tag !== "component") {
      return yield* new Forbidden({ action, message: "Only a component changes its items here" })
    }
    return actor
  })

/** The live item, which must be of the acting component's own types. */
const ownItem = (actor: ComponentActor, id: EntityId, lock: boolean) =>
  Effect.gen(function* () {
    const data = yield* ComponentData
    const item = yield* data.findItem(id, { lock })
    if (item === undefined || !item.type.startsWith(`${actor.componentId}:`)) {
      return yield* new NotFound({ entity: "item", id })
    }
    return item
  })

/** As a person: their role on the item. As the component itself: only that the item is its own. */
const requireOnItem = (id: EntityId, verb: string) =>
  Effect.gen(function* () {
    const actor = yield* actingComponent(`item.${verb}`)
    const item = yield* ownItem(actor, id, false)
    const authz = yield* Authz
    yield* authz.requireOn(`${item.type}.${verb}` as ResourceAction, id)
  })

const fullType = (actor: ComponentActor, name: string) =>
  Effect.gen(function* () {
    const type = componentEntityType(actor.componentId, name)
    if (!/^[a-z][a-z0-9-]{0,39}:[a-z][a-z0-9_]{0,39}$/.test(type)) {
      return yield* new ValidationError({ field: "type", message: `${name} is not an item type` })
    }
    return type
  })

export const createItem = Command.make("component.item.create", {
  input: Schema.Struct({
    type: Schema.String,
    title: Title,
    parentId: EntityId,
    restricted: Schema.Boolean,
  }),
  output: EntityId,
  authorize: (input) =>
    Effect.gen(function* () {
      const actor = yield* actingComponent("item.create")
      const type = yield* fullType(actor, input.type)
      yield* (yield* Authz).requireOn(`${type}.create` as ResourceAction, input.parentId)
    }),
  run: (input) =>
    Effect.gen(function* () {
      const actor = yield* actingComponent("item.create")
      const type = yield* fullType(actor, input.type)
      const data = yield* ComponentData
      const parent = yield* data.findItem(input.parentId, { lock: false })
      if (parent === undefined) return yield* new NotFound({ entity: "item", id: input.parentId })
      // A project is its own project; anything else sits in its parent's.
      const projectId = parent.type === "project" ? parent.id : parent.projectId
      const id = yield* createEntity({
        type: type as never,
        title: input.title,
        parentId: input.parentId,
        projectId: projectId as never,
        restricted: input.restricted,
      })
      yield* record({
        action: "component.item.create",
        entityId: id,
        entityType: type,
        projectId: projectId as never,
        details: { componentId: actor.componentId },
      })
      return id
    }),
})

export const updateItem = Command.make("component.item.update", {
  input: Schema.Struct({
    itemId: EntityId,
    title: Schema.optionalKey(Title),
    restricted: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Void,
  authorize: (input) => requireOnItem(input.itemId, "update"),
  run: (input) =>
    Effect.gen(function* () {
      const actor = yield* actingComponent("item.update")
      const item = yield* ownItem(actor, input.itemId, true)
      const changes = {
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.restricted === undefined ? {} : { restricted: input.restricted }),
      }
      yield* touchEntity(item.id, changes)
      if (input.restricted !== undefined && item.container) {
        yield* (yield* Authz).rebuild({ containerId: item.id })
      }
      yield* record({
        action: "component.item.update",
        entityId: item.id,
        entityType: item.type,
        projectId: item.projectId,
        diff: Object.fromEntries(
          Object.entries(changes).map(([field, value]) => [
            field,
            [item[field as keyof ComponentItemRow], value],
          ]),
        ),
      })
    }),
})

export const removeItem = Command.make("component.item.delete", {
  input: Schema.Struct({ itemId: EntityId }),
  output: Schema.Void,
  authorize: (input) => requireOnItem(input.itemId, "delete"),
  run: (input) =>
    Effect.gen(function* () {
      const actor = yield* actingComponent("item.delete")
      const item = yield* ownItem(actor, input.itemId, true)
      yield* softDeleteTree(item.id, new Date())
      yield* record({
        action: "component.item.delete",
        entityId: item.id,
        entityType: item.type,
        projectId: item.projectId,
      })
    }),
})

const principalDetails = (principal: ItemPrincipal) =>
  "userId" in principal
    ? { principalType: "user", principalId: principal.userId }
    : { principalType: "team", principalId: principal.teamId }

export const grantItem = Command.make("component.item.grant", {
  input: Schema.Struct({ itemId: EntityId, to: Principal, role: ResourceRole }),
  output: Schema.Void,
  authorize: (input) => requireOnItem(input.itemId, "manage_access"),
  run: (input) =>
    Effect.gen(function* () {
      const actor = yield* actingComponent("item.grant")
      const item = yield* ownItem(actor, input.itemId, true)
      const data = yield* ComponentData
      yield* data.setGrant(item.id, input.to, input.role, actor.onBehalfOf)
      if (item.container) yield* (yield* Authz).rebuild({ containerId: item.id })
      yield* record({
        action: "component.item.grant",
        entityId: item.id,
        entityType: item.type,
        projectId: item.projectId,
        details: { ...principalDetails(input.to), role: input.role },
      })
    }),
})

export const revokeItem = Command.make("component.item.revoke", {
  input: Schema.Struct({ itemId: EntityId, from: Principal }),
  output: Schema.Void,
  authorize: (input) => requireOnItem(input.itemId, "manage_access"),
  run: (input) =>
    Effect.gen(function* () {
      const actor = yield* actingComponent("item.revoke")
      const item = yield* ownItem(actor, input.itemId, true)
      const data = yield* ComponentData
      yield* data.removeGrant(item.id, input.from)
      if (item.container) yield* (yield* Authz).rebuild({ containerId: item.id })
      yield* record({
        action: "component.item.revoke",
        entityId: item.id,
        entityType: item.type,
        projectId: item.projectId,
        details: principalDetails(input.from),
      })
    }),
})

/** An entry in the item's history: `<component id>.<action>` on the item, as the actor. */
export const recordItem = Command.make("component.item.record", {
  input: Schema.Struct({
    itemId: EntityId,
    action: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_.]{0,63}$/)),
    details: Schema.Record(Schema.String, Schema.Unknown),
  }),
  output: Schema.Void,
  authorize: (input) => requireOnItem(input.itemId, "read"),
  run: (input) =>
    Effect.gen(function* () {
      const actor = yield* actingComponent("item.record")
      const item = yield* ownItem(actor, input.itemId, false)
      yield* record({
        action: `component.${actor.componentId}.${input.action}`,
        entityId: item.id,
        entityType: item.type,
        projectId: item.projectId,
        details: input.details,
      })
    }),
})
