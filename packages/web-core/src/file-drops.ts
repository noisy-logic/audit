/** Whether a drag carries files from outside the page, rather than text or a link inside it. */
export const carriesFiles = (dataTransfer: DataTransfer | null): boolean =>
  dataTransfer?.types.includes("Files") === true

/**
 * A file dropped where nothing takes it never makes the browser leave the app to show it: places
 * that accept files (editors, the chat pane) cancel the drag themselves; anywhere else the drag
 * shows it cannot drop and the drop does nothing. A file input keeps the browser's own handling.
 */
export const refuseStrayFileDrops = (target: Pick<Window, "addEventListener">): void => {
  const refuse = (event: DragEvent) => {
    if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) return
    if (event.target instanceof Element && event.target.closest('input[type="file"]') !== null) {
      return
    }
    event.preventDefault()
    if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "none"
  }
  target.addEventListener("dragover", refuse)
  target.addEventListener("drop", refuse)
}

/** The files a paste or drop carries; empty for text and links. */
export const filesOf = (transfer: DataTransfer | null | undefined): ReadonlyArray<File> => [
  ...(transfer?.files ?? []),
]
