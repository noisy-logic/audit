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
}

let show: (notice: Notice) => void = () => {}

/** Installs the interface's toast host. */
export const setToaster = (toaster: (notice: Notice) => void): void => {
  show = toaster
}

export const toast = (notice: Notice): void => show(notice)
