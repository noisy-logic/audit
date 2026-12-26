import { createContext } from "react"
import type { DocId } from "@audit/domain/ids"

/** The doc a wikilink or mention is shown in, and whether its viewer may resolve links in it. */
export interface WikilinkScope {
  /** `null` outside a doc (task descriptions, chat). */
  readonly docId: DocId | null
  /** True in a doc editor the viewer may write: unresolved links offer to create their doc. */
  readonly canResolve: boolean
}

export const WikilinkScopeContext = createContext<WikilinkScope>({
  docId: null,
  canResolve: false,
})
