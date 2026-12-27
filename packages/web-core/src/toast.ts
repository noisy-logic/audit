/**
 * Short notices the logic here raises (a page not available offline, edits that could not be
 * saved). Shown by whichever interface is running: it installs its toast host with `setToaster`
 * when it starts; until then notices are dropped.
 */
export interface Notice {
  readonly title: string
  readonly tone?: "error" | "success"
  readonly description?: string
  /** A notice with the same id replaces the one shown. */
  readonly id?: string
  /** How long it stays, in milliseconds; `Number.POSITIVE_INFINITY` until dismissed. */
  readonly duration?: number
  readonly action?: { readonly label: string; readonly onClick: () => void }
  /**
   * Called once when the notice goes away without its action being used: its time ran out or it
   * was closed. The host pauses that time while the notice is hovered or focused, so an action
   * offered for `duration` stays offered at least that long; what the action could undo is done
   * here, not on a timer of its own.
   */
  readonly onExpire?: () => void
}

// Until an interface installs its host nobody can see a notice, so one waiting to expire does so.
let show: (notice: Notice) => void = (notice) => notice.onExpire?.()

/** Installs the interface's toast host. */
export const setToaster = (toaster: (notice: Notice) => void): void => {
  show = toaster
}

export const toast = (notice: Notice): void => show(notice)
