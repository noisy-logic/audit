import { createContext, useContext } from "react"
import { askAssistant } from "../ai-store.ts"

/** What a generated block's buttons may do where it is shown. */
export interface GeneratedActions {
  /** Sends `message` as the person's own, visible message. Called only from a click. */
  readonly ask: (message: string) => void
  /** False while asking is not possible (a turn is still answering); such buttons are disabled. */
  readonly canAsk: boolean
}

/** Outside the assistant panel (a summary dialog), asking opens the panel with the message. */
const OPEN_PANEL: GeneratedActions = { ask: askAssistant, canAsk: true }

export const GeneratedActionsContext = createContext<GeneratedActions>(OPEN_PANEL)

export const useGeneratedActions = (): GeneratedActions => useContext(GeneratedActionsContext)
