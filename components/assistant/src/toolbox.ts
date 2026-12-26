/**
 * Every tool the model may call on this turn: the assistant's own, then those of each running
 * component that implements `assistant.tools`, as `<component>__<name>`. A tool is looked up again
 * by its name when a proposal is accepted, so a component that stopped since then refuses it.
 * The assistant's internal tools (doc upkeep, linking mentions) are found for their proposals but
 * never offered to the model.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { messageOf } from "./http.ts"
import { assistantTools, type AssistantToolInfo, type AssistantToolProvider } from "./tools.ts"

/** Separates a component's id from its tool's name in what the model sees. */
const SEPARATOR = "__"
const TOOL_NAME = /^[a-z][a-z0-9_]{0,39}$/

export interface ToolEntry extends AssistantToolInfo {
  readonly acceptedAs: "assistant" | "person"
  /** Only ever for a tool whose proposals the assistant makes (`acceptedAs: "assistant"`). */
  readonly autoApprovable: boolean
  /** The name the model sees. */
  readonly fullName: string
  /** The component that offers it; `null` for the assistant's own. */
  readonly componentId: string | null
  readonly provider: AssistantToolProvider
}

export interface Toolbox {
  /** The tools on offer to the model now; a component whose list fails is left out and logged. */
  readonly list: () => Promise<ReadonlyArray<ToolEntry>>
  /** A tool on offer, or one of the assistant's internal ones, by the name its proposal keeps. */
  readonly find: (fullName: string) => Promise<ToolEntry | undefined>
}

export const createToolbox = (
  host: ServerHost,
  own: AssistantToolProvider,
  internal: AssistantToolProvider,
): Toolbox => {
  const entries = (componentId: string | null, provider: AssistantToolProvider) =>
    provider.tools().then((tools) =>
      tools
        .filter(
          (tool) => TOOL_NAME.test(tool.name) && (tool.mode === "read" || tool.mode === "propose"),
        )
        .map((tool): ToolEntry => ({
          ...tool,
          acceptedAs: tool.acceptedAs === "person" ? "person" : "assistant",
          autoApprovable: tool.autoApprovable === true && tool.acceptedAs !== "person",
          description: tool.description.slice(0, 1000),
          fullName: componentId === null ? tool.name : `${componentId}${SEPARATOR}${tool.name}`,
          componentId,
          provider,
        })),
    )

  const list = async () => {
    const offered = await Promise.all(
      host.services.implementations(assistantTools).map(({ componentId, service }) =>
        entries(componentId.replaceAll("-", "_"), service).catch((error: unknown) => {
          host.log.warn(`The tools of ${componentId} could not be listed`, {
            error: messageOf(error),
          })
          return []
        }),
      ),
    )
    return [...(await entries(null, own)), ...offered.flat()]
  }

  return {
    list,
    find: async (fullName) =>
      [...(await entries(null, internal)), ...(await list())].find(
        (entry) => entry.fullName === fullName,
      ),
  }
}
