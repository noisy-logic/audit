/**
 * One generated block of an answer, loaded on demand. It renders the program with the shared
 * library when the program passes `inspectProgram`, and otherwise (generated answers off, an
 * invalid, oversized or hostile program, a renderer failure) shows its text version.
 */
// First: keeps `@openuidev/react-lang` from mounting its devtools in development.
import "./no-devtools.ts"
import "./generated.css"
import { Component, useMemo, useState, type ReactNode } from "react"
import { useLingui } from "@lingui/react/macro"
import { type ActionEvent, Renderer } from "@openuidev/react-lang"
import { MAX_MESSAGE_CHARS } from "@audit/genui/limits"
import { inspectProgram } from "@audit/genui/program"
import { programToMarkdown } from "@audit/genui/text"
import { MarkdownText } from "../../rich-text/rich-text.tsx"
import { useGeneratedActions } from "./actions.ts"
import { answerLibrary, type FormFields, FormFieldsContext } from "./library.tsx"

/** The text version, with a note when the block was refused rather than switched off. */
function TextBlock({ program, refused }: { readonly program: string; readonly refused: boolean }) {
  const { t } = useLingui()
  const markdown = useMemo(() => programToMarkdown(program), [program])
  return (
    <div className="space-y-1">
      <MarkdownText markdown={markdown} />
      {refused ? (
        <p className="text-xs text-fg-muted">{t`Part of this answer is shown as text.`}</p>
      ) : null}
    </div>
  )
}

/** A renderer failure shows the text version instead of breaking the answer. */
class BlockBoundary extends Component<
  { readonly fallback: ReactNode; readonly children: ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

const oneLine = (value: string) => value.replaceAll(/\s+/g, " ").trim()

/** A form's answers as `- Label: value` lines, in the form's own field order. */
const formAnswers = (fields: FormFields, event: ActionEvent, yes: string, no: string): string => {
  if (event.formName === undefined) return ""
  const state = event.formState?.[event.formName]
  if (typeof state !== "object" || state === null) return ""
  const lines: Array<string> = []
  for (const field of fields.get(event.formName) ?? []) {
    const entry: unknown = Reflect.get(state, field.name)
    const value =
      typeof entry === "object" && entry !== null && "value" in entry ? entry.value : entry
    const shown =
      typeof value === "boolean"
        ? value
          ? yes
          : no
        : typeof value === "string"
          ? oneLine(value)
          : ""
    if (shown !== "") lines.push(`- ${oneLine(field.label) || field.name}: ${shown}`)
  }
  return lines.join("\n")
}

function LiveBlock({
  program,
  streaming,
}: {
  readonly program: string
  readonly streaming: boolean
}) {
  const { t } = useLingui()
  const { ask } = useGeneratedActions()
  const [fields] = useState<FormFields>(() => new Map())
  const onAction = (event: ActionEvent) => {
    // Links and copying are plain elements in the buttons themselves; only questions arrive here.
    if (event.type !== "continue_conversation" || streaming) return
    const message = [oneLine(event.humanFriendlyMessage), formAnswers(fields, event, t`yes`, t`no`)]
      .filter((part) => part !== "")
      .join("\n\n")
      .slice(0, MAX_MESSAGE_CHARS)
    if (message !== "") ask(message)
  }
  return (
    <FormFieldsContext.Provider value={fields}>
      <Renderer
        response={program}
        library={answerLibrary}
        isStreaming={streaming}
        onAction={onAction}
      />
    </FormFieldsContext.Provider>
  )
}

export default function GeneratedBlock({
  program,
  streaming,
  render,
}: {
  readonly program: string
  readonly streaming: boolean
  readonly render: boolean
}) {
  const { t } = useLingui()
  const problems = useMemo(
    () => (render ? inspectProgram(program, { streaming }) : []),
    [program, streaming, render],
  )
  if (!render || problems.length > 0) {
    return <TextBlock program={program} refused={render && !streaming} />
  }
  return (
    <section
      aria-label={t`Generated content`}
      aria-busy={streaming}
      className="generated-block min-h-24 rounded-lg border border-hairline bg-elevated/40 p-3"
    >
      <BlockBoundary fallback={<TextBlock program={program} refused />}>
        <LiveBlock program={program} streaming={streaming} />
      </BlockBoundary>
    </section>
  )
}
