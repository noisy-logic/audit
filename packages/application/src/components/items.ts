/**
 * A component's own items: rows in core's `entities` of its registered types, so access, links,
 * search, history and retention work as for core's. Created, changed, shared and removed through
 * commands like core's, as the person the component acts for (who needs the role core would ask
 * of them) or as the component itself, which may only touch its own types.
 */
import { CurrentActor, type ComponentActor } from "@audit/domain/actor"
import { Conflict, Forbidden, NotFound, ValidationError } from "@audit/domain/errors"
import { EntityId, UserId } from "@audit/domain/ids"
import type { ResourceAction } from "@audit/domain/permissions"
import { ResourceRole } from "@audit/domain/roles"
import { Effect, Schema } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { createEntity, softDeleteTree, touchEntity } from "../entities.ts"
import { ReferenceStore, syncReferences } from "../references.ts"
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
    if (item === undefined || item.componentId !== actor.componentId) {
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

/** One of the acting component's registered item types, by its own name. */
const fullType = (actor: ComponentActor, name: string) =>
  Effect.gen(function* () {
    const found = /^[a-z][a-z0-9_]{0,39}$/.test(name)
      ? yield* (yield* ComponentData).ownItemType(actor.componentId, name)
      : undefined
    if (found === undefined) {
      return yield* new ValidationError({ field: "type", message: `${name} is not an item type` })
    }
    return found
  })

export const createItem = Command.make("component.item.create", {
  input: Schema.Struct({
    type: Schema.String,
    title: Title,
    /** `null`: a container of its own outside any project (a person's calendar). */
    parentId: Schema.NullOr(EntityId),
    restricted: Schema.Boolean,
    /** Another of its own items whose creator the new one keeps. */
    creatorOf: Schema.optionalKey(EntityId),
  }),
  output: EntityId,
  authorize: (input) =>
    Effect.gen(function* () {
      const actor = yield* actingComponent("item.create")
      const { type, container } = yield* fullType(actor, input.type)
      if (input.parentId === null) {
        // Nobody reads it until the component grants it: any active member may start one.
        if (!container) {
          return yield* new ValidationError({
            field: "parentId",
            message: "Only a container type may stand outside a project",
          })
        }
        return
      }
      yield* (yield* Authz).requireOn(`${type}.create` as ResourceAction, input.parentId)
    }),
  run: (input) =>
    Effect.gen(function* () {
      const actor = yield* actingComponent("item.create")
      const { type } = yield* fullType(actor, input.type)
      const data = yield* ComponentData
      const parent =
        input.parentId === null ? null : yield* data.findItem(input.parentId, { lock: false })
      if (parent === undefined) {
        return yield* new NotFound({ entity: "item", id: input.parentId ?? "" })
      }
      // A project is its own project; anything else sits in its parent's.
      const projectId =
        parent === null ? null : parent.type === "project" ? parent.id : parent.projectId
      let createdBy: UserId | null | undefined
      if (input.creatorOf !== undefined) {
        const [kept] = yield* data.itemDetails(actor.componentId, [input.creatorOf])
        if (kept === undefined || kept.deleted) {
          return yield* new NotFound({ entity: "item", id: input.creatorOf })
        }
        createdBy = kept.createdBy
      }
      const id = yield* createEntity({
        type: type as never,
        title: input.title,
        parentId: input.parentId,
        projectId: projectId as never,
        restricted: input.restricted,
        ...(createdBy === undefined ? {} : { createdBy }),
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
    /** The version the change was made from: a later one fails with a conflict. */
    version: Schema.optionalKey(Schema.Number),
  }),
  output: Schema.Number,
  authorize: (input) => requireOnItem(input.itemId, "update"),
  run: (input) =>
    Effect.gen(function* () {
      const actor = yield* actingComponent("item.update")
      const item = yield* ownItem(actor, input.itemId, true)
      if (input.version !== undefined && input.version !== item.version) {
        return yield* new Conflict({
          message: "It changed since it was loaded",
          current: { version: item.version },
        })
      }
      const changes = {
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.restricted === undefined ? {} : { restricted: input.restricted }),
      }
      const version = yield* touchEntity(item.id, changes)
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
      return version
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

/** The kinds of reference a component sets itself from one of its items to any item. */
export const SettableReferenceKind = Schema.Literals(["scheduled_for"])
export type SettableReferenceKind = typeof SettableReferenceKind.Type

/**
 * Sets the item's references of `kind` (an event scheduled for a task) to `targetIds`. A target it
 * adds must be live and readable by the actor; a missing and a hidden one answer alike. A target
 * the actor could never read stays, so removing it tells nothing about it.
 */
export const setItemReferences = Command.make("component.item.references", {
  input: Schema.Struct({
    itemId: EntityId,
    kind: SettableReferenceKind,
    targetIds: Schema.Array(EntityId).check(Schema.isMaxLength(200)),
  }),
  output: Schema.Void,
  authorize: (input) => requireOnItem(input.itemId, "update"),
  run: (input) =>
    Effect.gen(function* () {
      const actor = yield* actingComponent("item.references")
      const item = yield* ownItem(actor, input.itemId, true)
      const data = yield* ComponentData
      const authz = yield* Authz
      const store = yield* ReferenceStore
      const current = (yield* store.listTargets(item.id, input.kind)).flatMap((row) =>
        row.targetId === null ? [] : [row.targetId],
      )
      const wanted = new Set(input.targetIds)
      for (const targetId of wanted) {
        if (current.includes(targetId)) continue
        const target = yield* data.findItem(targetId, { lock: false })
        if (
          target === undefined ||
          !(yield* authz.can(`${target.type}.read` as ResourceAction, targetId))
        ) {
          return yield* new NotFound({ entity: "item", id: targetId })
        }
      }
      const kept: Array<EntityId> = []
      for (const targetId of current) {
        if (!wanted.has(targetId) && !(yield* authz.couldRead(targetId))) kept.push(targetId)
      }
      yield* syncReferences(
        item.id,
        input.kind,
        [...wanted, ...kept].map((targetId) => ({ targetId })),
      ).pipe(Effect.orDie)
    }),
})
