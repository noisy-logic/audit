/**
 * `assistant.tools`, the extension point through which components offer the assistant tools. A
 * component declares `"implements": { "assistant.tools": "^1.0.0" }` and registers an
 * `AssistantToolProvider` with `host.services.implement(assistantTools, provider)`; the assistant
 * lists the running ones on every turn. Another component imports the types only (`import type`)
 * and makes its own reference: `extensionRef<AssistantToolProvider>("assistant.tools")`.
 *
 * Each tool runs as the person who asked. A `read` tool answers with what it read and the items it
 * drew from; a `propose` tool changes nothing and answers with a proposal, which the person accepts
 * or rejects. Only an accepted proposal reaches `apply`, after the assistant checked again that the
 * person may still use it; the implementer's own host checks their rights on the items at that
 * moment. `apply` gets `person.assistant()`, whose list of commands is shorter than the person's,
 * unless the tool says its change is the person's own to make (`acceptedAs: "person"`). A person
 * may let the assistant make the proposals of an `autoApprovable` tool without asking; those are
 * always made as `person.assistant()`, so its shorter list still holds.
 */
import type { ExtensionRef, Person } from "@audit/component-sdk/server"

/** The version the assistant provides; implementers name a range such as `^1.0.0`. */
export const ASSISTANT_TOOLS_VERSION = "1.0.0"

/** A tool as the model is told about it. */
export interface AssistantToolInfo {
  /** `[a-z][a-z0-9_]{0,39}`, unique within the component; the model sees `<component>__<name>`. */
  readonly name: string
  /** What it does, for the model, in English. At most 1,000 characters. */
  readonly description: string
  /** JSON Schema of its input: an object. */
  readonly input: {
    readonly type: "object"
    readonly properties: Readonly<Record<string, unknown>>
    readonly required?: ReadonlyArray<string>
  }
  /** `read` answers at once; `propose` answers with a proposal the person must accept. */
  readonly mode: "read" | "propose"
  /**
   * Who makes an accepted proposal: `assistant` (the default) applies it as `person.assistant()`;
   * `person` applies it with the accepting person's own handle, for a change the assistant may not
   * make on its own, such as rewriting what people wrote (`host.docs.edit`).
   */
  readonly acceptedAs?: "assistant" | "person"
  /**
   * A low-risk change (linking two tasks) a person may let the assistant make without asking, by
   * naming the tool in their preferences. Ignored for a tool `acceptedAs: "person"`.
   */
  readonly autoApprovable?: boolean
}

/** What a `read` tool read for the person. */
export interface AssistantToolResult {
  readonly kind: "result"
  /** JSON, shown to the model. Only what the person may read. */
  readonly output: unknown
  /**
   * Every item the output was drawn from. The assistant keeps the answer only while the person may
   * read all of them: it drops one that names an item they may not read, and a stored answer is
   * masked again for anyone who lost one of them since.
   */
  readonly itemIds: ReadonlyArray<string>
}

/** A change a `propose` tool prepared; nothing is made until the person accepts it. */
export interface AssistantToolProposal {
  readonly kind: "proposal"
  /** One line, in the person's language when the tool knows it. */
  readonly summary: string
  /** What the person is shown, as label and value pairs. */
  readonly fields: ReadonlyArray<{ readonly label: string; readonly value: string }>
  /** A text before and after the change, shown as a diff. */
  readonly diff?: { readonly before: string; readonly after: string }
  /** What `apply` gets back once accepted: JSON. */
  readonly input: unknown
  /** The items it touches (a calendar): masked like a result's for someone who lost them. */
  readonly itemIds: ReadonlyArray<string>
}

export type AssistantToolAnswer = AssistantToolResult | AssistantToolProposal

/** What an accepted proposal made. */
export interface AssistantToolApplied {
  /** JSON, shown to the person and the model. */
  readonly output: unknown
  /** The items it made or changed. */
  readonly itemIds: ReadonlyArray<string>
}

/** What a component implements of `assistant.tools`. */
export interface AssistantToolProvider {
  /** Its tools. Asked on every turn: answer from memory. */
  readonly tools: () => Promise<ReadonlyArray<AssistantToolInfo>>
  /**
   * Runs `name` as `person` with the input the model wrote (check it: the model makes mistakes and
   * text it read can steer it). Throw to refuse; the message goes back to the model.
   */
  readonly run: (name: string, person: Person, input: unknown) => Promise<AssistantToolAnswer>
  /**
   * Makes an accepted proposal of `name` as `person`: the assistant acting for them, or the
   * person themselves for a tool `acceptedAs: "person"`.
   */
  readonly apply: (name: string, person: Person, input: unknown) => Promise<AssistantToolApplied>
}

/**
 * The assistant's own side of `assistant.tools` (`host.services.optional`): whether there is any AI
 * for a person now, so a component shows its AI entry points only then.
 */
export interface AssistantAvailability {
  readonly available: (userId: string) => Promise<boolean>
}

/** The extension point, for `host.services.implement` and the assistant's listing. */
export const assistantTools: ExtensionRef<AssistantToolProvider> = {
  id: "assistant.tools",
  extension: true,
}
