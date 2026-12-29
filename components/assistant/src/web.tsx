/**
 * The assistant's web half. All of it exists for a person only while AI works for them: a provider
 * is set up, AI is on for the workspace and their role, and they did not turn it off themselves;
 * a change to any of these reaches every open tab (`availability` on its realtime topic) and its
 * places come and go at once. A person who turned it off keeps their own settings, to turn it on
 * again; an admin keeps the workspace's, to set it up. Every place loads its own code when first
 * shown: nothing of the panel downloads before it opens.
 *
 * Its one-shot actions follow the same answer, each also its feature's switch, and load their
 * code when picked: none asks a provider anything before the person does.
 */
import {
  type ActionTarget,
  type Availability,
  type ComponentAction,
  defineWeb,
  lazy,
  type Readable,
  type Slot,
  type WebContext,
  writable,
} from "@audit/component-sdk/web"
import type { Feature } from "./config.ts"
import { loadWords } from "./web/words.ts"

/** Its server's answer as the places' availability: `settings` for a person who opted out. */
const availabilityOf = (answer: unknown): Availability => {
  if (typeof answer !== "object" || answer === null) return false
  if ("available" in answer && answer.available === true) return true
  return "reason" in answer && answer.reason === "opted_out" ? "settings" : false
}

// The reader's language, known once `available` ran (always before a place loads).
let locale = "en"

/** A place's code with the words of the reader's language, both downloaded when it first shows. */
const place = <P,>(load: () => Promise<{ readonly default: Slot<P> }>) =>
  lazy(async () => (await Promise.all([load(), loadWords(locale)]))[0])

/** Its server's latest availability answer for this context, asked again when it changes. */
const answers = new WeakMap<WebContext, Readable<unknown>>()
const answerOf = (context: WebContext): Readable<unknown> => {
  const known = answers.get(context)
  if (known !== undefined) return known
  const answer = writable<unknown>(context.availability.get())
  context.availability.subscribe(() => answer.set(context.availability.get()))
  // Settings, providers, roles or the person's own switch changed: asked again, and every read
  // of the assistant's that depends on it follows.
  context.onRealtime("availability", () => {
    void context.queryClient.invalidateQueries({ queryKey: ["assistant"] })
    context.api.json<unknown>("GET", "/availability").then(answer.set, () => {})
  })
  answers.set(context, answer)
  return answer
}

/** Whether `feature` is on for the person, followed live. */
const featureOn = (context: WebContext, feature: Feature): Readable<boolean> => {
  const answer = answerOf(context)
  const read = () => {
    const now = answer.get()
    if (typeof now !== "object" || now === null || !("features" in now)) return false
    const features = now.features
    return (
      typeof features === "object" && features !== null && Reflect.get(features, feature) === true
    )
  }
  return { get: read, subscribe: answer.subscribe }
}

type ActionsModule = typeof import("./web/actions.ts")

/** An action of `feature`, its code and the reader's words loaded when picked. */
const action = (
  feature: Feature,
  run: (module: ActionsModule, target: ActionTarget, context: WebContext) => void,
): ComponentAction => ({
  run: async (target, context) => {
    const [module] = await Promise.all([import("./web/actions.ts"), loadWords(context.locale)])
    run(module, target, context)
  },
  shown: (context) => featureOn(context, feature),
})

const settings = place(() => import("./web/settings.tsx"))
const proposals = place(() => import("./web/proposals-page.tsx"))

const proposalPath = (target: {
  readonly entityId: string
  readonly text: (key: string) => string | null
}) => {
  const path = target.text("path")
  return path !== null && path.startsWith("/proposals")
    ? `/x/assistant${path}`
    : "/x/assistant/proposals"
}

export default defineWeb({
  available: (context: WebContext): Readable<Availability> => {
    locale = context.locale
    const answer = answerOf(context)
    return { get: () => availabilityOf(answer.get()), subscribe: answer.subscribe }
  },
  panels: { chat: place(() => import("./web/panel.tsx")) },
  actions: {
    rewrite: action("editor", (module, target, context) =>
      module.offerText(target, context, "rewrite"),
    ),
    shorten: action("editor", (module, target, context) =>
      module.offerText(target, context, "shorten"),
    ),
    fix_grammar: action("editor", (module, target, context) =>
      module.offerText(target, context, "fix_grammar"),
    ),
    translate: action("editor", (module, target, context) =>
      module.offerText(target, context, "translate"),
    ),
    summarize: action("editor", (module, target, context) =>
      module.offerText(target, context, "summarize"),
    ),
    link_mentions: action("editor", (module, target, context) =>
      module.linkMentions(target, context),
    ),
    summarize_chat: action("chat", (module, target, context) =>
      module.summarizeChat(target, context),
    ),
    draft_reply: action(
      "chat",
      (module, target, context) => void module.draftReply(target, context),
    ),
    summarize_column: action("board", (module, target, context) =>
      module.columnAction(target, context, "summarize_column"),
    ),
    triage: action("board", (module, target, context) =>
      module.columnAction(target, context, "triage"),
    ),
    break_down: action("board", (module, target, context) => module.breakDown(target, context)),
    agenda: action("assistant", (module, target, context) =>
      module.aboutEvent(target, context, "askAgenda"),
    ),
    meeting_prep: action("assistant", (module, target, context) =>
      module.aboutEvent(target, context, "askPrep"),
    ),
    summarize_week: action("assistant", (module, target, context) =>
      module.summarizeWeek(target, context),
    ),
    continue_writing: action("assistant", (module, target, context) =>
      module.aboutDoc(target, context, "askContinue"),
    ),
    extract_tasks: action("assistant", (module, target, context) =>
      module.aboutDoc(target, context, "askTasks"),
    ),
  },
  pages: { "/proposals": proposals, "/proposals/:id": proposals },
  settings: {
    workspace: place(() => import("./web/admin.tsx")),
    user: settings,
    project: settings,
  },
  commands: { ask: (context) => context.panels.toggle("chat") },
  notifications: { proposal: proposalPath, digest: () => "/settings/x/assistant" },
})
