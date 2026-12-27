/**
 * GitHub's web half. Each place loads its own code when it is first shown: the cards where an
 * address is written, the section of a task, the set-up and a person's account (on the GitHub page
 * and in settings) and the search the palette opens. A card's chunk carries none of the pages; the
 * marks on tasks' cards load theirs the first time a board shows one.
 */
import { defineWeb, lazy, type TaskMark, writable } from "@audit/component-sdk/web"

export default defineWeb({
  pages: {
    "/": lazy(() => import("./web/home.tsx")),
    "/connect": lazy(() => import("./web/account.tsx")),
    "/find": lazy(() => import("./web/find.tsx")),
  },
  linkCards: { item: lazy(() => import("./web/card.tsx")) },
  sections: { task_github: lazy(() => import("./web/section.tsx")) },
  taskMarks: {
    tracking: (context, taskIds) => {
      const marks = writable<ReadonlyMap<string, TaskMark>>(new Map())
      return {
        get: marks.get,
        subscribe: (listener) => {
          const stopListening = marks.subscribe(listener)
          let stopFollowing: (() => void) | undefined
          let gone = false
          void import("./web/marks.ts").then(({ followMarks }) => {
            if (!gone) stopFollowing = followMarks(context, taskIds, marks.set)
          })
          return () => {
            gone = true
            stopListening()
            stopFollowing?.()
          }
        },
      }
    },
  },
  settings: {
    workspace: lazy(() => import("./web/setup.tsx")),
    user: lazy(() => import("./web/account.tsx")),
  },
  commands: {
    find: (context) => context.navigate("/find"),
    connect: (context) => context.navigate("/connect"),
    setup: (context) => context.navigate("/"),
  },
})
