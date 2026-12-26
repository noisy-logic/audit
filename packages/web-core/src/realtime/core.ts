import { keys } from "../queries.ts"
import type { RealtimeFeature } from "./cache.ts"

/** The workspace itself: people, teams, invites, projects, tags and links between items. */
export const coreRealtime: RealtimeFeature = {
  events: {
    MembersChanged: { invalidate: () => [keys.members, keys.session] },
    InvitesChanged: { invalidate: () => [keys.invites] },
    TeamsChanged: { invalidate: () => [keys.teams] },
    RolesChanged: { invalidate: () => [keys.session] },
    WorkspaceUpdated: { invalidate: () => [keys.workspace, keys.session] },
    ProfileUpdated: { invalidate: () => [keys.session, keys.members] },
    PreferencesChanged: { invalidate: () => [keys.session] },
    BacklinksChanged: {
      invalidate: (event) => (event.entityId === null ? [] : [["backlinks", event.entityId]]),
    },
    TagsChanged: { invalidate: () => [["tags"]] },
    ProjectChanged: {
      invalidate: () => [["projects"], ["admin", "projects"], ["project"], ["access"]],
    },
  },
  liveKeys: [
    keys.session,
    keys.members,
    keys.invites,
    keys.teams,
    keys.workspace,
    keys.projects,
    keys.adminProjects,
    ["project"],
    ["access"],
  ],
}
