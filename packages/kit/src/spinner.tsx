import { useStrings } from "./strings.tsx"

/** The only spinner: inside buttons that are working. Elsewhere loading is a skeleton. */
export const Spinner = (props: { size?: number; label?: string }) => {
  const strings = useStrings()
  return (
    <svg
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 16 16"
      fill="none"
      role="img"
      aria-label={props.label ?? strings.loading}
      class="shrink-0 animate-spin"
    >
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" stroke-opacity="0.25" stroke-width="2" />
      <path
        d="M14.5 8A6.5 6.5 0 0 0 8 1.5"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
      />
    </svg>
  )
}
