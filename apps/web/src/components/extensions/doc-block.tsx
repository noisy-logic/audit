/**
 * A component's block in a doc: a fenced code block whose language is `<component id>.<type>`.
 * The stored Markdown is always that fence; while the component is missing, turned off, still
 * loading or failed, the block shows its source, so nothing in the doc is lost or rewritten.
 */
import { useLingui } from "@lingui/react/macro"
import type { EnabledComponent } from "@audit/domain/components/schema"
import { useEnabledComponents } from "../../lib/extensions/enabled.ts"
import { ComponentFailure, ComponentFrame } from "./frame.tsx"

export interface DocBlockProps {
  /** Identifies the block among the mounted ones (the editor's portals). */
  readonly portalKey: string
  readonly language: string
  readonly source: string
  readonly editable: boolean
  readonly onChange: (source: string) => void
}

/** The component and block type a fence language names, or `null` for an ordinary language. */
export const parseBlockLanguage = (
  language: string,
): { readonly componentId: string; readonly type: string } | null => {
  const match = /^([a-z][a-z0-9-]{0,39})\.([A-Za-z0-9_-]{1,64})$/.exec(language)
  return match === null ? null : { componentId: match[1] ?? "", type: match[2] ?? "" }
}

/** The enabled component that renders blocks of `language`, if any. */
export const blockComponent = (
  components: ReadonlyArray<EnabledComponent>,
  language: string,
): EnabledComponent | null => {
  const parsed = parseBlockLanguage(language)
  if (parsed === null) return null
  const component = components.find((candidate) => candidate.id === parsed.componentId)
  const declared = component?.contributes.docBlocks?.some((block) => block.type === parsed.type)
  return component !== undefined && declared === true ? component : null
}

function Source({ language, source }: { readonly language: string; readonly source: string }) {
  return (
    <pre>
      <code className={`language-${language}`}>{source}</code>
    </pre>
  )
}

const ignore = () => undefined

export function ComponentDocBlock({ language, source, editable, onChange }: DocBlockProps) {
  const { t } = useLingui()
  const component = blockComponent(useEnabledComponents(), language)
  const type = parseBlockLanguage(language)?.type ?? ""
  const sourceView = <Source language={language} source={source} />
  if (component === null) return sourceView
  return (
    <ComponentFrame
      key={component.web}
      component={component}
      loading={sourceView}
      failure={(error, retry) => (
        <div className="grid gap-2">
          {sourceView}
          <ComponentFailure name={component.name} error={error} onRetry={retry} inline />
        </div>
      )}
      render={(web) => {
        const Block = web.docBlocks?.[type]
        if (Block === undefined) throw new Error(t`Its web module has no ${type} block.`)
        return <Block source={source} editable={editable} onChange={editable ? onChange : ignore} />
      }}
    />
  )
}
