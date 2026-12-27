/**
 * Ports for Obsidian vaults: the import records (`VaultImportStore`). The zip codec is the shared
 * `ZipArchive`; the rules (limits, paths, what goes where) live in the use cases.
 */
import type {
  VaultImportFailure,
  VaultImportId,
  VaultImportPhase,
  VaultImportReport,
  VaultImportStatus,
} from "@audit/domain/docs/vault"
import type { EntityId, FolderId, UserId } from "@audit/domain/ids"
import { Context, type Effect } from "effect"

/** A vault import as stored. */
export interface VaultImportRow {
  readonly id: VaultImportId
  readonly createdBy: UserId
  readonly parentId: EntityId
  readonly name: string
  /** Blob key of the uploaded zip until the import ends. */
  readonly zipKey: string | null
  readonly status: VaultImportStatus
  readonly phase: VaultImportPhase
  readonly done: number
  readonly total: number
  readonly rootFolderId: FolderId | null
  readonly report: VaultImportReport | null
  readonly failure: VaultImportFailure | null
  readonly createdAt: Date
  readonly finishedAt: Date | null
}

export interface NewVaultImport {
  readonly id: VaultImportId
  readonly createdBy: UserId
  readonly parentId: EntityId
  readonly name: string
  readonly zipKey: string
}

/** Columns a running import updates. */
export interface VaultImportPatch {
  readonly status?: VaultImportStatus
  readonly phase?: VaultImportPhase
  readonly done?: number
  readonly total?: number
  readonly rootFolderId?: FolderId | null
  readonly report?: VaultImportReport | null
  readonly failure?: VaultImportFailure | null
  readonly zipKey?: string | null
  readonly finishedAt?: Date | null
}

export interface VaultImportStoreShape {
  readonly insert: (row: NewVaultImport) => Effect.Effect<void>
  readonly find: (id: VaultImportId) => Effect.Effect<VaultImportRow | undefined>
  readonly update: (id: VaultImportId, patch: VaultImportPatch) => Effect.Effect<void>
}

export class VaultImportStore extends Context.Service<VaultImportStore, VaultImportStoreShape>()(
  "@audit/application/VaultImportStore",
) {}
