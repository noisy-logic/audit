import { Trans } from "@lingui/react/macro"
import { Paperclip } from "lucide-react"
import { useRef, useState, type DragEvent } from "react"
import { carriesFiles } from "@audit/web-core/file-drops"

/**
 * Files dropped anywhere on a chat pane (messages, header, composer) are attached to its message.
 * `onFiles` is `null` while the pane has no composer (archived, not joined): drops are then left to
 * the app-wide refusal. `over` says when to show the drop target.
 */
export const useFileDrop = (onFiles: ((files: ReadonlyArray<File>) => void) | null) => {
  const [over, setOver] = useState(false)
  // dragenter and dragleave fire for every child crossed; the target shows until the last leave.
  const depth = useRef(0)
  const leave = () => {
    depth.current = 0
    setOver(false)
  }
  if (onFiles === null) return { over: false, dropProps: {} }
  return {
    over,
    dropProps: {
      onDragEnter: (event: DragEvent) => {
        if (!carriesFiles(event.dataTransfer)) return
        depth.current += 1
        setOver(true)
      },
      onDragLeave: (event: DragEvent) => {
        if (!carriesFiles(event.dataTransfer)) return
        depth.current -= 1
        if (depth.current <= 0) leave()
      },
      onDragOver: (event: DragEvent) => {
        if (!carriesFiles(event.dataTransfer)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = "copy"
      },
      onDrop: (event: DragEvent) => {
        leave()
        // The composer's editor and box take drops on themselves first.
        if (event.nativeEvent.defaultPrevented || event.dataTransfer.files.length === 0) return
        event.preventDefault()
        onFiles([...event.dataTransfer.files])
      },
    },
  }
}

/** The drop target shown over a chat pane while files are dragged over it. */
export function FileDropTarget() {
  return (
    <div className="pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-focus bg-surface/90 text-base font-medium text-fg-strong">
      <Paperclip aria-hidden className="size-6 text-fg-muted" />
      <Trans>Drop files to attach them to your message</Trans>
    </div>
  )
}
