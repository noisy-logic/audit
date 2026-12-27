/**
 * Item types: what core asks of an entity type besides access. Where an item opens and what it is
 * called (`routes`), which items a written `[[name]]` names (`named`), and an item's title, text
 * and rich text for search (`index`), each answered per type by an `ItemResolver`. Core's types,
 * built-in features' and components' resolve through the same seam, so links, search and name
 * lookups never join a feature's tables.
 *
 * The persisted half is the `entity_types` and `notification_kinds` registries (`ItemTypeStore`):
 * a component registers its types there as `<component id>:<name>`, and they are hidden while it is
 * not enabled and deleted with its entities when it is purged.
 */
import {
  COMPONENT_ENTITY_TYPE,
  componentEntityType,
  type EntityType,
  FEATURE_ENTITY_TYPE,
} from "@audit/domain/entity"
import { type Actor, CurrentActor } from "@audit/domain/actor"
import { ValidationError } from "@audit/domain/errors"
import type { EntityId } from "@audit/domain/ids"
import { Context, Effect, Layer, Schema } from "effect"

/** Where an item opens and what it shows besides its title. */
export interface ItemRoute {
  readonly id: EntityId
  /** App path the item opens at; `null` when it has no page of its own. */
  readonly href: string | null
  /** What the item is called where its type composes it; `null` keeps `entities.title`. */
  readonly title: string | null
  readonly projectSlug: string | null
  /** A task's number. */
  readonly number: number | null
  /** A message's channel. */
  readonly channelId: EntityId | null
  /** When a dated item takes place, for links to its day. */
  readonly startsAt: Date | null
}

/** An item a written `[[name]]` names, whoever may see it. */
export interface NamedItem {
  readonly id: EntityId
  /** What the link names it by: a person's, channel's or item's name. */
  readonly name: string
  readonly title: string
}

/** What search indexes for an item its type's resolver indexes. */
export interface IndexedItem {
  readonly id: EntityId
  readonly title: string
  /** Plain text; never a title of something its readers may not see. */
  readonly text: string
  /**
   * Rich text in the editor's JSON: its mentions, links and wikilinks become the item's references.
   */
  readonly content?: unknown
}

export interface ItemResolver {
  /** The entity types it answers for; a type has one resolver at a time. */
  readonly types: ReadonlyArray<EntityType>
  /**
   * Routes for `ids`, all of its types and already found visible to `viewer`; one call per batch.
   * An id it gives no route has no page. A project's slug is given only to a viewer who may see
   * the project: it is made from the name, which can be confidential.
   */
  readonly routes: (
    ids: ReadonlyArray<EntityId>,
    viewer: Actor,
  ) => Effect.Effect<ReadonlyArray<ItemRoute>>
  /**
   * Live items of `type` whose name is one of `names`, ignoring case, whoever may see them: the
   * caller keeps only what its viewer can see.
   */
  readonly named?: (
    type: EntityType,
    names: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<NamedItem>>
  /**
   * Its types a plain `[[Title]]` names when no doc answers to the title (an event series by its
   * name), through `named`.
   */
  readonly namedByTitle?: ReadonlyArray<EntityType>
  /**
   * Title and text for search of `ids`, live or deleted; an id it skips keeps what it had. Core's
   * types derive theirs from their own rows and leave this out.
   */
  readonly index?: (ids: ReadonlyArray<EntityId>) => Effect.Effect<ReadonlyArray<IndexedItem>>
}

export interface ItemResolversShape {
  /**
   * Adds a resolver for its types; a type that already has one is a defect. The returned effect
   * removes it again (a component that stops).
   */
  readonly register: (resolver: ItemResolver) => Effect.Effect<Effect.Effect<void>>
  readonly forType: (type: string) => ItemResolver | undefined
  /** Every resolver that indexes its items, with its types. */
  readonly indexing: () => ReadonlyArray<ItemResolver>
  /** The types a plain `[[Title]]` names when no doc answers, in registration order. */
  readonly namedByTitle: () => ReadonlyArray<EntityType>
}

/** The resolvers running on this instance: core's from the start, a component's while it runs. */
export class ItemResolvers extends Context.Service<ItemResolvers, ItemResolversShape>()(
  "@audit/application/ItemResolvers",
) {}

/** A registry holding `initial` (core's resolvers); `register` adds to it for as long as asked. */
export const makeItemResolvers = (initial: ReadonlyArray<ItemResolver>): ItemResolversShape => {
  const byType = new Map<string, ItemResolver>()
  const add = (resolver: ItemResolver) => {
    const taken = resolver.types.find((type) => byType.has(type))
    if (taken !== undefined) throw new Error(`entity type ${taken} already has a resolver`)
    for (const type of resolver.types) byType.set(type, resolver)
  }
  for (const resolver of initial) add(resolver)
  return {
    register: (resolver) =>
      Effect.sync(() => {
        add(resolver)
        return Effect.sync(() => {
          for (const type of resolver.types) {
            if (byType.get(type) === resolver) byType.delete(type)
          }
        })
      }),
    forType: (type) => byType.get(type),
    indexing: () =>
      [...new Set(byType.values())].filter((resolver) => resolver.index !== undefined),
    namedByTitle: () =>
      [...new Set(byType.values())].flatMap((resolver) => resolver.namedByTitle ?? []),
  }
}

/** `ItemResolvers` over `initial`, for adapters that build core's resolvers. */
export const itemResolversLayer = <E, R>(
  initial: Effect.Effect<ReadonlyArray<ItemResolver>, E, R>,
): Layer.Layer<ItemResolvers, E, R> =>
  Layer.effect(ItemResolvers, Effect.map(initial, makeItemResolvers))

/**
 * Routes of `items` by id: one call per resolver, whatever the mix of types. Items whose type has
 * no resolver, or that their resolver gives none, are missing. Callers pass only items their viewer
 * may see.
 */
export const itemRoutes = (items: ReadonlyArray<{ readonly id: string; readonly type: string }>) =>
  Effect.gen(function* () {
    const resolvers = yield* ItemResolvers
    const viewer = yield* CurrentActor
    const batches = new Map<ItemResolver, Set<EntityId>>()
    for (const item of items) {
      const resolver = resolvers.forType(item.type)
      if (resolver === undefined) continue
      const batch = batches.get(resolver)
      if (batch === undefined) batches.set(resolver, new Set([item.id as EntityId]))
      else batch.add(item.id as EntityId)
    }
    const routes = yield* Effect.forEach([...batches], ([resolver, ids]) =>
      resolver.routes([...ids], viewer),
    )
    return new Map<string, ItemRoute>(routes.flat().map((route) => [route.id, route]))
  })

/**
 * A component's entity type as it declares it; the registry names it `<component id>:<name>`, or
 * `<name>` alone when it is `bare` (checked against core's own names by the manifest).
 */
export interface ItemTypeDeclaration {
  /** Lowercase letters, digits and `_`, starting with a letter. */
  readonly name: string
  readonly bare: boolean
  /** Grants on it flow down to the items under it, as on a board or a channel. */
  readonly container: boolean
  readonly linkable: boolean
  readonly searchable: boolean
}

/** A registry row: a type and what core does with it. */
export interface EntityTypeRow {
  readonly type: EntityType
  readonly container: boolean
  readonly linkable: boolean
  readonly searchable: boolean
}

/** A registered entity type, with the component that owns it (`null` for core's). */
export interface VisibleEntityType extends EntityTypeRow {
  readonly componentId: string | null
}

/** A type already holds entities and was declared with another `container`. */
export class ItemTypeConflict extends Schema.TaggedError<ItemTypeConflict>()("ItemTypeConflict", {
  type: Schema.String,
  message: Schema.String,
}) {}

export interface ItemTypeStoreShape {
  /**
   * Adds or updates `componentId`'s types. Fails with `ItemTypeConflict` when a type that holds
   * entities would change `container`.
   */
  readonly registerEntityTypes: (
    componentId: string,
    rows: ReadonlyArray<EntityTypeRow>,
  ) => Effect.Effect<void, ItemTypeConflict>
  /** Adds `componentId`'s notification kinds; existing ones stay. */
  readonly registerNotificationKinds: (
    componentId: string,
    kinds: ReadonlyArray<string>,
  ) => Effect.Effect<void>
  /**
   * The component a registered notification kind belongs to (`null` for core's), or `undefined`
   * when it is not registered or its component is not enabled.
   */
  readonly findActiveNotificationKind: (
    kind: string,
  ) => Effect.Effect<{ readonly componentId: string | null } | undefined>
  /** Linkable item types (not containers) of the components that run: an event, say. */
  readonly linkableComponentItems: () => Effect.Effect<ReadonlyArray<EntityType>>
  /** The registered types that are not hidden (those of components that run), by name. */
  readonly visibleTypes: () => Effect.Effect<ReadonlyArray<VisibleEntityType>>
}

export class ItemTypeStore extends Context.Service<ItemTypeStore, ItemTypeStoreShape>()(
  "@audit/application/ItemTypeStore",
) {}

/** `<component id>:<name>` (or a bare `<name>`), refused unless it has the registry's shape. */
const componentName = (componentId: string, name: string, bare: boolean) => {
  const full = bare ? name : componentEntityType(componentId, name)
  return (bare ? FEATURE_ENTITY_TYPE : COMPONENT_ENTITY_TYPE).test(full)
    ? Effect.succeed(full)
    : Effect.fail(
        new ValidationError({
          field: "name",
          message: `${name} must be lowercase letters, digits and _, starting with a letter`,
        }),
      )
}

/** Registers a component's entity types (`<component id>:<name>`) in `entity_types`. */
export const registerComponentItemTypes = (
  componentId: string,
  declarations: ReadonlyArray<ItemTypeDeclaration>,
) =>
  Effect.gen(function* () {
    const rows = yield* Effect.forEach(declarations, (declaration) =>
      Effect.map(componentName(componentId, declaration.name, declaration.bare), (type) => ({
        type,
        container: declaration.container,
        linkable: declaration.linkable,
        searchable: declaration.searchable,
      })),
    )
    if (rows.length === 0) return
    yield* (yield* ItemTypeStore).registerEntityTypes(componentId, rows)
  })

/** Registers a component's notification kinds (`<component id>:<name>`) in `notification_kinds`. */
export const registerComponentNotificationKinds = (
  componentId: string,
  names: ReadonlyArray<{ readonly kind: string; readonly bare: boolean }>,
) =>
  Effect.gen(function* () {
    const kinds = yield* Effect.forEach(names, ({ kind, bare }) =>
      componentName(componentId, kind, bare),
    )
    if (kinds.length === 0) return
    yield* (yield* ItemTypeStore).registerNotificationKinds(componentId, kinds)
  })
