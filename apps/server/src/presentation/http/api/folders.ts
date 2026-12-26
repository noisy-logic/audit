/** Handlers for the `folders` API group. */
import * as folderCommands from "@audit/application/docs/folders"
import * as docQueries from "@audit/application/docs/queries"
import { Effect } from "effect"
import type { GroupHandlers } from "../contract/handlers.ts"
import type { ServerServices } from "../services.ts"

export const foldersHandlers: GroupHandlers<"folders", ServerServices> = {
  create: ({ payload }) => folderCommands.createFolder.execute(payload),
  get: ({ params }) => docQueries.getFolder(params.folderId),
  rename: ({ params, payload }) =>
    folderCommands.renameFolder.execute({ folderId: params.folderId, ...payload }),
  move: ({ params, payload }) =>
    folderCommands.moveFolder.execute({ folderId: params.folderId, ...payload }),
  delete: ({ params, payload }) =>
    folderCommands.deleteFolder.execute({ folderId: params.folderId, ...payload }),
  restore: ({ params }) => folderCommands.restoreFolder.execute({ folderId: params.folderId }),
  duplicate: ({ params }) => folderCommands.duplicateFolder.execute({ folderId: params.folderId }),
  setRestricted: ({ params, payload }) =>
    folderCommands.setFolderRestricted.execute({ folderId: params.folderId, ...payload }),
  grant: ({ params, payload }) =>
    folderCommands.grantFolderAccess
      .execute({ folderId: params.folderId, ...payload })
      .pipe(Effect.asVoid),
  revoke: ({ params, payload }) =>
    folderCommands.revokeFolderAccess
      .execute({ folderId: params.folderId, ...payload })
      .pipe(Effect.asVoid),
}
