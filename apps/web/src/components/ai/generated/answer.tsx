/**
 * An AI answer: Markdown prose with generated blocks. This module stays light (the fence splitter
 * imports nothing); the renderer, the component library and the parser load on demand, only when
 * an answer has a block.
 */
import { lazy, Suspense, useMemo } from "react"
import { hasGeneratedBlocks, splitAnswer } from "@audit/genui/segments"
import { MAX_BLOCKS } from "@audit/genui/limits"
import { Skeleton } from "@audit/ui/skeleton.tsx"
import { MarkdownText } from "../../rich-text/rich-text.tsx"

// Loaded on demand: the renderer, library and parser stay out of the app shell (`check:bundle`).
const GeneratedBlock = lazy(() => import("./block.tsx"))

/** Holds the block's place while the renderer loads, so the answer does not jump when it arrives. */
function BlockPlaceholder() {
  return (
    <div aria-hidden="true" className="space-y-2 rounded-lg border border-hairline p-3">
      <Skeleton className="h-4 w-2/5" />
      <Skeleton className="h-20 w-full" />
    </div>
  )
}

/**
 * Renders an answer. `generative`: blocks render as components; otherwise (the person or the
 * workspace turned them off) each block shows as its text version. `streaming`: the answer is
 * still arriving, so a half-written fence is held back and the last block renders progressively.
 */
export function AnswerText({
  text,
  generative,
  streaming = false,
  className,
}: {
  readonly text: string
  readonly generative: boolean
  readonly streaming?: boolean
  readonly className?: string | undefined
}) {
  const segments = useMemo(() => splitAnswer(text, { streaming }), [text, streaming])
  if (!segments.some((segment) => segment.kind === "block")) {
    return <MarkdownText markdown={text} className={className} />
  }
  // The ordinal of each block; past `MAX_BLOCKS`, blocks show as text.
  const ordinals = segments.map(
    (_, index) => segments.slice(0, index + 1).filter((segment) => segment.kind === "block").length,
  )
  return (
    <div className={["space-y-3", className ?? ""].join(" ")}>
      {segments.map((segment, index) => {
        // Keys are positions: a streaming answer only ever appends, so nothing remounts.
        if (segment.kind === "markdown") return <MarkdownText key={index} markdown={segment.text} />
        return (
          <Suspense key={index} fallback={<BlockPlaceholder />}>
            <GeneratedBlock
              program={segment.program}
              streaming={streaming && !segment.closed}
              render={generative && (ordinals[index] ?? 0) <= MAX_BLOCKS}
            />
          </Suspense>
        )
      })}
    </div>
  )
}

/**
 * The text version of an answer, for copying and inserting: plain Markdown, no blocks. The parser
 * is imported on demand, like the renderer, and only for answers that have a block.
 */
export const answerAsText = async (text: string): Promise<string> =>
  hasGeneratedBlocks(text) ? (await import("@audit/genui/text")).textVersion(text) : text
