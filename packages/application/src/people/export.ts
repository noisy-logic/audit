/**
 * The signed-in person's own data. Shared content (tasks, comments, messages, docs, files) is
 * filtered by what the current actor can see, so nothing the person can no longer see leaks out.
 * What features keep for the person comes as their own sections (`PersonalData.export`), and what
 * components keep as `components`.
 */
import { taskRef } from "@audit/domain/projects/refs"
import { CurrentActor } from "@audit/domain/actor"
import { NotFound } from "@audit/domain/errors"
import type { UserId } from "@audit/domain/ids"
import type { PersonalExport } from "@audit/domain/people/schema"
import { Effect } from "effect"
import { PeopleReads } from "./ports.ts"
import { componentsPersonalExport } from "../components/personal.ts"
import { Contributions } from "../contributions.ts"

export const buildPersonalExport = (userId: UserId) =>
  Effect.gen(function* () {
    const reads = yield* PeopleReads
    const viewer = yield* CurrentActor

    const profile = yield* reads.findExportProfile(userId)
    if (profile === undefined) return yield* new NotFound({ entity: "member", id: userId })

    const prefs = yield* reads.listNotificationPrefs(userId)
    const taskRows = yield* reads.listExportTasks(viewer, userId)
    const commentRows = yield* reads.listExportComments(viewer, userId)
    const messageRows = yield* reads.listExportMessages(viewer, userId)
    const docRows = yield* reads.listExportDocs(viewer, userId)
    const fileRows = yield* reads.listExportFiles(viewer, userId)
    const trailRows = yield* reads.listUserTrail(userId)
    const sections: Record<string, unknown> = {}
    for (const data of (yield* Contributions).all("personalData")) {
      Object.assign(sections, yield* data.export(viewer, userId))
    }
    // Sections go out as plain JSON (dates as ISO text), as core's own fields are written.
    const featureSections = JSON.parse(JSON.stringify(sections)) as Record<string, unknown>

    const bundle: PersonalExport = {
      ...featureSections,
      exportedAt: new Date(),
      profile: { userId, ...profile },
      notificationPrefs: prefs,
      tasks: taskRows.map((row) => ({
        id: row.id,
        ref: row.projectSlug === null ? null : taskRef(row.projectSlug, row.number),
        title: row.title,
        createdByMe: row.createdBy === userId,
        assignedToMe: row.assignedToMe,
        createdAt: row.createdAt,
      })),
      comments: commentRows,
      messages: messageRows,
      docs: docRows,
      files: fileRows,
      trail: trailRows,
      components: yield* componentsPersonalExport(userId),
    }
    return bundle
  })
