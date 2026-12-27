import { useEffect, useMemo, useState } from "react"
import { type Katex, loadedKatex, loadKatex, renderMath } from "@audit/web-core/editor/math"

/** KaTeX once it has loaded; `null` until then. Starts the load on first use. */
const useKatex = (): Katex | null => {
  const [katex, setKatex] = useState(loadedKatex)
  useEffect(() => {
    if (katex !== null) return
    let live = true
    loadKatex().then(
      (module) => live && setKatex(module),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [katex])
  return katex
}

/**
 * A rendered formula. The TeX source shows until KaTeX loads; a formula that does not parse shows
 * its source and the error in place, so one bad formula never breaks the rest of the document.
 * The markup is KaTeX's own output with `trust: false`: it escapes every character of the source.
 */
export function MathTex({ latex, display }: { readonly latex: string; readonly display: boolean }) {
  const katex = useKatex()
  const result = useMemo(
    () => (katex === null ? null : renderMath(katex, latex, display)),
    [katex, latex, display],
  )
  const Tag = display ? "div" : "span"
  const kind = display ? "math-block" : "math-inline"
  if (result === null) return <Tag className={`${kind} math-source`}>{latex}</Tag>
  if ("error" in result) {
    // Inline errors keep the line's flow: the message is the tooltip. Display math shows it below.
    return (
      <Tag className={`${kind} math-source`} data-math-error="" title={result.error}>
        {display ? <code>{latex}</code> : latex}
        {display ? <span className="math-error-message">{result.error}</span> : null}
      </Tag>
    )
  }
  // oxlint-disable-next-line react/no-danger -- KaTeX output with `trust: false`, see above.
  return <Tag className={kind} dangerouslySetInnerHTML={{ __html: result.html }} />
}
