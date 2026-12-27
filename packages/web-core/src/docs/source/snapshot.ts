import { t } from "@lingui/core/macro"
import type { DocId } from "@audit/domain/ids"
import { callApi } from "../../api.ts"

/** The version every source-mode session takes before its first write. */
export const takeSourceSnapshot = async (docId: DocId): Promise<void> => {
  await callApi((api) =>
    api.docs.createVersion({ params: { docId }, payload: { label: t`Before source mode` } }),
  )
}
