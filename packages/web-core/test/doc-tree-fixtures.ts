import { type DocNode, type FolderNode, WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { DocId, EntityId, FolderId, ProjectId } from "@audit/domain/ids"

export const space = WORKSPACE_SPACE_ID
export const projectId = "00000000-0000-4000-8000-0000000000a1" as ProjectId

/** A stable UUID per name. */
export const itemId = <Id extends EntityId>(name: string) =>
  `00000000-0000-4000-8000-${Bun.hash(name).toString(16).padStart(12, "0").slice(-12)}` as Id

const parentOf = (parent: string | null) => (parent === null ? space : itemId<EntityId>(parent))

/** A space folder named `name` (also its title) inside `parent` (`null`: the top level). */
export const folder = (
  name: string,
  parent: string | null,
  position: string,
  extra: Partial<FolderNode> = {},
): FolderNode => ({
  id: itemId<FolderId>(name),
  parentId: parentOf(parent),
  projectId: null,
  title: name,
  position,
  restricted: false,
  personal: false,
  daily: false,
  createdBy: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  version: 1,
  ...extra,
})

/** A space doc named `name` (also its title) inside `parent` (`null`: the top level). */
export const doc = (
  name: string,
  parent: string | null,
  position: string,
  extra: Partial<DocNode> = {},
): DocNode => ({
  id: itemId<DocId>(name),
  parentId: parentOf(parent),
  projectId: null,
  title: name,
  icon: null,
  position,
  restricted: false,
  reviewEveryDays: null,
  ownerUserId: null,
  verifiedAt: null,
  lastEditedAt: null,
  updatedAt: new Date(0),
  createdAt: new Date(0),
  createdBy: null,
  version: 1,
  dailyDate: null,
  personal: false,
  properties: {},
  aliases: [],
  ...extra,
})
