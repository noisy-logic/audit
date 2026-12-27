import { useEffect, useState } from "react"
import { useLingui } from "@lingui/react/macro"
import { useTheme } from "@audit/ui/theme.tsx"
import { type DiagramResult, renderDiagram } from "@audit/web-core/editor/mermaid"

/**
 * A diagram from Mermaid source. The source shows as code until the diagram is ready and, with
 * the error, when it does not parse, so a broken diagram never breaks the document.
 */
export function MermaidDiagram({ source }: { readonly source: string }) {
  const { t } = useLingui()
  const dark = useTheme().resolvedTheme === "dark"
  const [result, setResult] = useState<DiagramResult | null>(null)
  useEffect(() => {
    let live = true
    void renderDiagram(source, dark).then((next) => live && setResult(next))
    return () => {
      live = false
    }
  }, [source, dark])
  if (result === null || "error" in result) {
    return (
      <div className="mermaid-diagram" data-mermaid-error={result === null ? undefined : ""}>
        <pre>
          <code className="language-mermaid">{source}</code>
        </pre>
        {result === null ? null : (
          <p className="mermaid-error-message">
            {t`This diagram could not be drawn: ${result.error}`}
          </p>
        )}
      </div>
    )
  }
  return (
    <div
      className="mermaid-diagram"
      // oxlint-disable-next-line react/no-danger -- Mermaid "strict" output, sanitised above.
      dangerouslySetInnerHTML={{ __html: result.svg }}
    />
  )
}
