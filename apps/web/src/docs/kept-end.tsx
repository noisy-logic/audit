/**
 * A name cut in its middle when it does not fit, its end kept: "Notes: mobile navigation 131"
 * and "… 136" differ at the end, and cut there they all read the same. The end is the last word
 * when it is short (a narrow tab cuts even a short name), else the last characters of a long one.
 */
const TAIL = 12

const tailAt = (text: string): number => {
  const space = text.lastIndexOf(" ", text.length - 2)
  if (space > 0 && space >= text.length - TAIL) return space
  return text.length <= TAIL * 2 ? text.length : text.length - Math.round(TAIL * 0.75)
}

export const KeptEnd = (props: { text: string }) => {
  const at = () => tailAt(props.text)
  return (
    <span class="flex min-w-0" dir="auto">
      <span class="truncate">{props.text.slice(0, at())}</span>
      <span class="shrink-0 whitespace-pre">{props.text.slice(at())}</span>
    </span>
  )
}
