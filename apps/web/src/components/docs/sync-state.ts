/**
 * The connection to the shared document: loading, sending edits, everything saved, offline (edits
 * stay on this device), or refusing this person's edits.
 */
export type SyncState = "connecting" | "saving" | "synced" | "offline" | "unsaved"

/**
 * What the status bar says about the shared document. "Saved" only while the app reaches the
 * server, the document finished its handshake and the server confirmed every edit: an open socket
 * keeps the handshake flag set for a while after the network went away.
 */
export const syncState = (state: {
  readonly unsaved: boolean
  readonly online: boolean
  readonly synced: boolean
  readonly pending: boolean
}): SyncState => {
  if (state.unsaved) return "unsaved"
  if (!state.online) return "offline"
  if (!state.synced) return "connecting"
  return state.pending ? "saving" : "synced"
}
