import { generate } from "lean-qr"
import { toSvgPath } from "lean-qr/extras/svg"
import { createMemo } from "solid-js"

/** The quiet zone a reader needs around the code, in modules (ISO 18004). */
const QUIET = 4

/**
 * An authenticator app's setup address as a QR code: dark on white in either theme, since phone
 * cameras read that best, hence fixed colours rather than the theme's. Loaded only on the step that
 * shows it (`lazy`).
 */
const TotpQr = (props: { uri: string; label: string }) => {
  const code = createMemo(() => generate(props.uri))
  const side = () => code().size + QUIET * 2
  return (
    <svg
      role="img"
      aria-label={props.label}
      viewBox={`${-QUIET} ${-QUIET} ${side()} ${side()}`}
      class="size-40 shrink-0 rounded-md"
      shape-rendering="crispEdges"
    >
      <rect x={-QUIET} y={-QUIET} width={side()} height={side()} fill="white" />
      <path d={toSvgPath(code())} fill="black" />
    </svg>
  )
}

export default TotpQr
