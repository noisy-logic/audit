import { useRef } from "react"
import { Button, type ButtonProps } from "./button.tsx"

export type FileButtonProps = Omit<ButtonProps, "onClick" | "type" | "render"> & {
  /** Called with the chosen files; never with none. */
  readonly onFiles: (files: ReadonlyArray<File>) => void
  readonly accept?: string
  readonly multiple?: boolean
  /** Id of the hidden file input, for a form or a test to reach it. */
  readonly inputId?: string
}

/**
 * A button that picks files, in place of the browser's file input: it looks like our other
 * buttons and is named by its text, and the same file can be chosen twice in a row.
 */
export function FileButton({
  onFiles,
  accept,
  multiple,
  inputId,
  variant = "outline",
  disabled,
  ...props
}: FileButtonProps) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <Button
        type="button"
        variant={variant}
        disabled={disabled}
        onClick={() => input.current?.click()}
        {...props}
      />
      <input
        ref={input}
        id={inputId}
        type="file"
        hidden
        tabIndex={-1}
        accept={accept}
        multiple={multiple}
        disabled={disabled === true}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])]
          event.target.value = ""
          if (files.length > 0) onFiles(files)
        }}
      />
    </>
  )
}
