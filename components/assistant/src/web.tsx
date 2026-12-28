/**
 * The assistant's web half. All of it exists for a person only while AI works for them: a provider
 * is set up, AI is on for the workspace and their role, and they did not turn it off themselves;
 * a change to any of these reaches every open tab (`availability` on its realtime topic) and its
 * places come and go at once. A person who turned it off keeps their own settings, to turn it on
 * again; an admin keeps the workspace's, to set it up. Every place loads its own code when first
 * shown: nothing of the panel downloads before it opens.
 */
import {
  type Availability,
  defineWeb,
  lazy,
  type Slot,
  type WebContext,
  writable,
} from "@audit/component-sdk/web"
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
  available: (context: WebContext) => {
    locale = context.locale
    const answer = writable<Availability>(availabilityOf(context.availability.get()))
    context.availability.subscribe(() => answer.set(availabilityOf(context.availability.get())))
    // Settings, providers, roles or the person's own switch changed: asked again, and every read
    // of the assistant's that depends on it follows.
    context.onRealtime("availability", () => {
      void context.queryClient.invalidateQueries({ queryKey: ["assistant"] })
      context.api.json<unknown>("GET", "/availability").then(
        (next) => answer.set(availabilityOf(next)),
        () => {},
      )
    })
    return answer
  },
  panels: { chat: place(() => import("./web/panel.tsx")) },
  pages: { "/proposals": proposals, "/proposals/:id": proposals },
  settings: {
    workspace: place(() => import("./web/admin.tsx")),
    user: settings,
    project: settings,
  },
  commands: { ask: (context) => context.panels.toggle("chat") },
  notifications: { proposal: proposalPath, digest: () => "/settings/x/assistant" },
})
