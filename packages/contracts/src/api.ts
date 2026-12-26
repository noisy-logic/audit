import { HttpApi, OpenApi } from "effect/http-api"
import { documentIdempotencyKey } from "./idempotency.ts"
import {
  InvitesApi,
  JoinApi,
  MeApi,
  MembersApi,
  SetupApi,
  TeamsApi,
  WorkspaceApi,
} from "./identity/api.ts"
import { BoardsApi, ProjectsApi } from "./projects/api.ts"
import { DocsApi, EntitiesApi, FoldersApi } from "./docs/api.ts"
import { NotificationsApi } from "./notifications/api.ts"
import { TasksApi } from "./tasks/api.ts"
import { TrailApi } from "./trail/api.ts"
import { ChatApi } from "./chat/api.ts"
import { CalendarApi } from "./calendar/api.ts"
import { AdminApi, SignupApi } from "./admin/api.ts"
import { PeopleApi } from "./people/api.ts"
import { SearchApi } from "./search/api.ts"
import { TagsApi } from "./tags/api.ts"
import { AiAdminApi, AiApi } from "./ai/api.ts"
import { GraphApi } from "./graph/api.ts"
import {
  ComponentSettingsApi,
  ComponentsAdminApi,
  ComponentsApi,
  DelegationsAdminApi,
  LinksApi,
} from "./components/api.ts"
import { RolesApi } from "./roles/api.ts"
import { AuthAdminApi, AuthApi, AuthSessionApi, IdentityLinksApi } from "./auth/api.ts"

/** The REST API served under `/api`, shared by the server and the typed web client. */
export const AuditApi = HttpApi.make("audit")
  .add(AuthApi)
  .add(AuthSessionApi)
  .add(AuthAdminApi)
  .add(SetupApi)
  .add(JoinApi)
  .add(MeApi)
  .add(WorkspaceApi)
  .add(MembersApi)
  .add(IdentityLinksApi)
  .add(InvitesApi)
  .add(TeamsApi)
  .add(RolesApi)
  .add(TrailApi)
  .add(ProjectsApi)
  .add(BoardsApi)
  .add(TasksApi)
  .add(DocsApi)
  .add(FoldersApi)
  .add(EntitiesApi)
  .add(NotificationsApi)
  .add(ChatApi)
  .add(CalendarApi)
  .add(AdminApi)
  .add(SignupApi)
  .add(PeopleApi)
  .add(SearchApi)
  .add(TagsApi)
  .add(AiAdminApi)
  .add(AiApi)
  .add(GraphApi)
  .add(ComponentsApi)
  .add(ComponentsAdminApi)
  .add(DelegationsAdminApi)
  .add(ComponentSettingsApi)
  .add(LinksApi)
  .annotateMerge(OpenApi.annotations({ title: "audit API", version: "1.0.0" }))
  .annotate(OpenApi.Transform, documentIdempotencyKey)
