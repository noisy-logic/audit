/**
 * A name cut in its middle when it does not fit, its end kept: "Notes: mobile navigation 131"
 * and "… 136" differ at the end, and cut there they all read the same. The end is the last word
 * when it is short (a narrow tab cuts even a short name), else the last characters of a long one.
 */
const TAIL = 12
/**
 * Characters of the start kept before the end gives way too: "(2)" alone names nothing. Each counts
 * as less than most are wide: more would leave a gap after a short, narrow word ("Daily notes").
 */
const HEAD = 6
const NARROW_EM = 0.4

const tailAt = (text: string): number => {
  const space = text.lastIndexOf(" ", text.length - 2)
  if (space > 0 && space >= text.length - TAIL) return space
  return text.length <= TAIL * 2 ? text.length : text.length - Math.round(TAIL * 0.75)
}

export const KeptEnd = (props: { text: string }) => {
  const at = () => tailAt(props.text)
  return (
    <span class="flex min-w-0" dir="auto">
      <span class="truncate" style={{ "min-width": `${Math.min(at(), HEAD) * NARROW_EM}em` }}>
        {props.text.slice(0, at())}
      </span>
      {/* Shrinks only once the start is down to its least: its factor is next to none. */}
      <span class="shrink-[0.001] overflow-hidden text-ellipsis whitespace-pre">
        {props.text.slice(at())}
      </span>
    </span>
  )
}
