/**
 * Every Postgres persistence adapter of core. Requires `Db` and `SqlClient` from `databaseLayer`.
 * Built-in features bring their own adapters, registered with the feature.
 */
import { authzLayer } from "@audit/application/authz"
import { Layer } from "effect"
import { VaultImportStoreLive } from "./vault.ts"
import { AccessStoreLive } from "./authz.ts"
import { DocsReadsLive, DocsStoreLive } from "./docs.ts"
import { EntityStoreLive } from "./entities.ts"
import { FileReadsLive, FileStoreLive } from "./files.ts"
import { IdempotencyStoreLive } from "./idempotency.ts"
import { NotificationReadsLive, NotificationStoreLive } from "./notifications.ts"
import { PeopleReadsLive, PeopleStoreLive } from "./people.ts"
import { ProjectReadsLive, ProjectStoreLive } from "./projects.ts"
import { IdentityReadsLive, IdentityStoreLive } from "./identity.ts"
import { RealtimeReadsLive } from "./realtime.ts"
import { ReferenceStoreLive } from "./references.ts"
import { TrailStoreLive } from "./trail.ts"
import { TransactionsLive } from "./transactions.ts"
import { ChannelStoreLive, MessageStoreLive } from "./chat/store.ts"
import { ChatReadsLive } from "./chat/reads.ts"
import { TaskReadsLive } from "./tasks/reads.ts"
import { TaskStoreLive } from "./tasks/store.ts"
import { DevReadsLive } from "./dev.ts"
import { AdminStoreLive, AdminReadsLive } from "./admin.ts"
import { SearchStoreLive, SearchReadsLive } from "./search.ts"
import { TagStoreLive } from "./tags.ts"
import { ComponentDataLive } from "./component-data.ts"
import { ComponentEventsLive } from "./component-events.ts"
import { ComponentStoreLive } from "./components.ts"
import { ItemResolversLive, ItemTypeStoreLive } from "./items.ts"
import { RoleStoreLive } from "./roles.ts"
import { AuthStoreLive } from "./auth.ts"

export const PersistenceLive = Layer.mergeAll(
  TransactionsLive,
  Layer.provideMerge(authzLayer, AccessStoreLive),
  EntityStoreLive,
  IdempotencyStoreLive,
  ReferenceStoreLive,
  TrailStoreLive,
  NotificationStoreLive,
  NotificationReadsLive,
  FileStoreLive,
  FileReadsLive,
  PeopleStoreLive,
  PeopleReadsLive,
  ProjectReadsLive,
  ProjectStoreLive,
  DocsStoreLive,
  DocsReadsLive,
  ChannelStoreLive,
  MessageStoreLive,
  ChatReadsLive,
  IdentityStoreLive,
  IdentityReadsLive,
  RealtimeReadsLive,
  TaskStoreLive,
  TaskReadsLive,
  SearchStoreLive,
  SearchReadsLive,
  TagStoreLive,
  AdminStoreLive,
  AdminReadsLive,
  DevReadsLive,
  VaultImportStoreLive,
  ComponentStoreLive,
  ComponentDataLive,
  ComponentEventsLive,
  ItemTypeStoreLive,
  ItemResolversLive,
  RoleStoreLive,
  AuthStoreLive,
)
