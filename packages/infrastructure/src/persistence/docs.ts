/**
 * Docs persistence: doc and folder rows with their entity fields, versions, access grants and doc
 * comments.
 */
import {
  type DailyScope,
  type DocRow,
  DocsReads,
  DocsStore,
  type DocPrincipal,
  type FolderRow,
  type TitledDocRow,
  type TitledPlaceRow,
  type TreeItemRow,
} from "@audit/application/docs/ports"
import {
  accessEntries,
  comments,
  docAnchors,
  docs,
  docVersions,
  entities,
  folders,
  projects,
  userProfiles,
} from "@audit/db/schema"
import type { Actor } from "@audit/domain/actor"
import type { DocComment, DocProperties, FolderCrumb } from "@audit/domain/docs/schema"
import type { CommentId, DocId, EntityId, FolderId, ProjectId, UserId } from "@audit/domain/ids"
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, type SQL, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"
import { accessChange } from "./access.ts"
import { projectSlugFor, visibilityCondition } from "./authz.ts"

/** A Postgres regex matching `phrase` as whole words (no letter, digit or `_` either side). */
const wordPattern = (phrase: string) =>
  `(^|[^[:alnum:]_])${phrase.replace(/[\\^$.|?*+()[\]{}]/g, "\\$&")}($|[^[:alnum:]_])`

/** Docs of a daily-notes scope: a person's private docs, or a project's shared ones. */
const dailyScope = (scope: DailyScope) =>
  scope.ownerId === undefined
    ? and(eq(docs.projectId, scope.projectId), isNull(docs.personalOwnerId))
    : and(eq(docs.personalOwnerId, scope.ownerId), isNull(docs.projectId))

/** The "Daily notes" folder of a daily-notes scope. */
const dailyFolderScope = (scope: DailyScope) =>
  scope.ownerId === undefined
    ? and(eq(entities.projectId, scope.projectId), isNull(folders.personalOwnerId))
    : and(eq(folders.personalOwnerId, scope.ownerId), isNull(entities.projectId))

/** Matches the access row for one principal on one doc or folder. */
const principalMatch = (resourceId: EntityId, principal: DocPrincipal) =>
  principal.principalType === "role"
    ? and(
        eq(accessEntries.resourceId, resourceId),
        eq(accessEntries.principalType, "role"),
        eq(accessEntries.principalRole, principal.principalRole),
      )
    : and(
        eq(accessEntries.resourceId, resourceId),
        eq(accessEntries.principalType, principal.principalType),
        eq(accessEntries.principalId, principal.principalId),
      )

/**
 * The live docs and folders inside `folderId` at any depth (`id`, `type`, `parent_id`, `title`,
 * `created_by`, `depth`), each after the folder holding it.
 */
const folderContents = (folderId: FolderId) => sql`
  with recursive tree(id, type, parent_id, title, created_by, depth) as (
    select e.id, e.type, e.parent_id, e.title, e.created_by, 1 from entities e
    where e.parent_id = ${folderId} and e.deleted_at is null and e.type in ('doc', 'folder')
    union all
    select e.id, e.type, e.parent_id, e.title, e.created_by, t.depth + 1
    from entities e join tree t on e.parent_id = t.id
    where t.type = 'folder' and e.deleted_at is null and e.type in ('doc', 'folder')
  ) cycle id set is_cycle using visited
  select id, type, parent_id, title, created_by, depth from tree where not is_cycle`

/**
 * The titles of the folders above the entity in `idColumn`, outermost first, as a `text[]`; a
 * folder `viewer` cannot see is `hidden` (`''` for link paths, which no path names; `null` to
 * show). Its aliases start with `ft_` so they never shadow the caller's inside `idColumn`.
 */
export const folderTitles = (viewer: Actor, idColumn: SQL, hidden: SQL) => sql<
  Array<string | null>
>`(
  with recursive ft_up(id, parent_id, type, title, depth) as (
    select ft_p.id, ft_p.parent_id, ft_p.type, ft_p.title, 1 from entities ft_p
    where ft_p.id = (select ft_c.parent_id from entities ft_c where ft_c.id = ${idColumn})
    union all
    select ft_p.id, ft_p.parent_id, ft_p.type, ft_p.title, ft_up.depth + 1
    from ft_up join entities ft_p on ft_p.id = ft_up.parent_id where ft_up.type = 'folder'
  ) cycle id set is_cycle using visited
  select coalesce(array_agg(
    case when ${visibilityCondition(viewer, sql`ft_up.id`)} then ft_up.title else ${hidden} end
    order by ft_up.depth desc), '{}')
  from ft_up where ft_up.type = 'folder' and not ft_up.is_cycle
)`

export const DocsStoreLive = Layer.effect(
  DocsStore,
  Effect.gen(function* () {
    const db = yield* Db

    return DocsStore.of({
      findEntity: (id) =>
        db
          .select({
            type: entities.type,
            parentId: entities.parentId,
            projectId: entities.projectId,
            createdBy: entities.createdBy,
            deletedAt: entities.deletedAt,
          })
          .from(entities)
          .where(eq(entities.id, id))
          .pipe(
            Effect.map(([row]) =>
              row === undefined
                ? undefined
                : {
                    type: row.type,
                    parentId: row.parentId as EntityId | null,
                    projectId: row.projectId as ProjectId | null,
                    createdBy: row.createdBy as UserId | null,
                    deletedAt: row.deletedAt,
                  },
            ),
            Effect.orDie,
          ),

      lockChildren: (parentIds) =>
        Effect.forEach(
          [...new Set(parentIds)].toSorted(),
          (parentId) =>
            db.execute(
              sql`select pg_advisory_xact_lock(hashtext(${`audit:doc_children:${parentId}`}))`,
            ),
          { discard: true },
        ).pipe(Effect.orDie),

      insertDoc: (doc) => db.insert(docs).values(doc).pipe(Effect.asVoid, Effect.orDie),

      updateDoc: (docId, patch) =>
        db.update(docs).set(patch).where(eq(docs.id, docId)).pipe(Effect.asVoid, Effect.orDie),

      updateSearchText: (docId, searchText, at) =>
        db
          .update(entities)
          .set({ searchText, updatedAt: at })
          .where(eq(entities.id, docId))
          .pipe(Effect.asVoid, Effect.orDie),

      updateSubtreeProject: (id, projectId) =>
        db
          .execute(
            sql`
              -- A per-row probe of the parent_id index (softDeleteTree in entities.ts explains why).
              with recursive subtree(id) as (
                select id from entities where parent_id = ${id}
                union all
                select c.id from subtree s cross join lateral (
                  select e.id from entities e where e.parent_id = s.id offset 0
                ) c
              ) cycle id set is_cycle using visited,
              moved as (
                update entities set project_id = ${projectId}
                where id in (select id from subtree)
                returning id
              )
              update docs set project_id = ${projectId} where id in (select id from moved)`,
          )
          .pipe(Effect.asVoid, Effect.orDie),

      deleteAccess: (resourceId, principal) =>
        db
          .delete(accessEntries)
          .where(principalMatch(resourceId, principal))
          .pipe(Effect.asVoid, Effect.orDie),

      insertAccess: (grant) =>
        db
          .insert(accessEntries)
          .values({
            resourceId: grant.resourceId,
            principalType: grant.principal.principalType,
            principalId: grant.principal.principalId,
            principalRole: grant.principal.principalRole,
            role: grant.role,
            grantedBy: grant.grantedBy,
          })
          .pipe(Effect.asVoid, Effect.orDie),

      copyAccess: (fromId, toId, grantedBy) =>
        db
          .execute(
            sql`insert into access_entries
                (resource_id, principal_type, principal_id, principal_role, role, granted_by)
              select ${toId}, principal_type, principal_id, principal_role, role, ${grantedBy}
              from access_entries where resource_id = ${fromId}`,
          )
          .pipe(Effect.asVoid, Effect.orDie),

      insertFolder: (folder) => db.insert(folders).values(folder).pipe(Effect.asVoid, Effect.orDie),

      setFolderPosition: (folderId, position) =>
        db
          .update(folders)
          .set({ position })
          .where(eq(folders.id, folderId))
          .pipe(Effect.asVoid, Effect.orDie),

      copyDoc: (fromId, toId, position, editedBy) =>
        db
          .execute(
            sql`insert into docs (id, project_id, position, icon, ydoc, content, content_text,
                last_edited_by, last_edited_at, owner_user_id, aliases, personal_owner_id,
                properties)
              select ${toId}, project_id, ${position}, icon, ydoc, content, content_text,
                ${editedBy}, now(), ${editedBy}, aliases, personal_owner_id, properties
              from docs where id = ${fromId}`,
          )
          .pipe(Effect.asVoid, Effect.orDie),

      insertVersion: (docId, state, kind, label, createdBy) =>
        db
          .insert(docVersions)
          .values({
            docId,
            version: sql`(select coalesce(max(${docVersions.version}), 0) + 1 from ${docVersions} where ${docVersions.docId} = ${docId})`,
            snapshot: state.snapshot,
            content: state.content,
            label,
            kind,
            createdBy,
          })
          .returning({ version: docVersions.version })
          .pipe(
            Effect.map(([row]) => row!.version),
            Effect.orDie,
          ),

      findVersionSnapshot: (versionId) =>
        db
          .select({
            docId: docVersions.docId,
            version: docVersions.version,
            snapshot: docVersions.snapshot,
            content: docVersions.content,
          })
          .from(docVersions)
          .where(eq(docVersions.id, versionId))
          .pipe(
            Effect.map(([row]) =>
              row === undefined ? undefined : { ...row, docId: row.docId as DocId },
            ),
            Effect.orDie,
          ),

      listCompactionCandidates: (thresholdBytes) =>
        db
          .select({ id: docs.id })
          .from(docs)
          .innerJoin(entities, eq(entities.id, docs.id))
          .where(
            and(isNull(entities.deletedAt), sql`octet_length(${docs.ydoc}) > ${thresholdBytes}`),
          )
          .pipe(
            Effect.map((rows) => rows.map((row) => row.id as DocId)),
            Effect.orDie,
          ),

      replaceYdocIfUnchanged: (docId, expected, replacement) =>
        db
          .update(docs)
          .set({ ydoc: replacement })
          .where(and(eq(docs.id, docId), eq(docs.ydoc, expected)))
          .returning({ id: docs.id })
          .pipe(
            Effect.map((replaced) => replaced.length > 0),
            Effect.orDie,
          ),

      listReviewDue: (now) =>
        db
          .select({
            id: docs.id,
            title: entities.title,
            projectId: docs.projectId,
            ownerUserId: docs.ownerUserId,
            reviewNotifiedAt: docs.reviewNotifiedAt,
          })
          .from(docs)
          .innerJoin(entities, eq(entities.id, docs.id))
          .where(
            and(
              isNull(entities.deletedAt),
              isNotNull(docs.ownerUserId),
              isNotNull(docs.reviewEveryDays),
              sql`coalesce(${docs.verifiedAt}, ${entities.createdAt}) + make_interval(days => ${docs.reviewEveryDays}) <= ${now}`,
              or(
                isNull(docs.reviewNotifiedAt),
                sql`${docs.reviewNotifiedAt} <= ${now} - make_interval(days => ${docs.reviewEveryDays})`,
              ),
            ),
          )
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({
                id: row.id as DocId,
                title: row.title,
                projectId: row.projectId as ProjectId | null,
                ownerUserId: row.ownerUserId as UserId | null,
                reviewNotifiedAt: row.reviewNotifiedAt,
              })),
            ),
            Effect.orDie,
          ),

      markReviewNotified: (docId, at) =>
        db
          .update(docs)
          .set({ reviewNotifiedAt: at })
          .where(eq(docs.id, docId))
          .pipe(Effect.asVoid, Effect.orDie),

      findCommentOnDoc: (docId, commentId) =>
        db
          .select({ id: comments.id })
          .from(comments)
          .where(and(eq(comments.id, commentId), eq(comments.targetId, docId)))
          .pipe(
            Effect.map(([row]) => row?.id as CommentId | undefined),
            Effect.orDie,
          ),

      insertComment: (comment) =>
        db
          .insert(comments)
          .values({
            id: comment.id,
            targetId: comment.docId,
            authorId: comment.authorId,
            anchor: comment.anchor,
            body: comment.body,
            bodyText: comment.bodyText,
            parentCommentId: comment.parentCommentId,
            assistedBy: comment.assistedBy,
          })
          .pipe(Effect.asVoid, Effect.orDie),

      updateComment: (commentId, patch) =>
        db
          .update(comments)
          .set(patch)
          .where(eq(comments.id, commentId))
          .pipe(Effect.asVoid, Effect.orDie),

      setProjectDailyNotes: (projectId, enabled) =>
        db
          .update(projects)
          .set({ dailyNotes: enabled })
          .where(eq(projects.id, projectId))
          .pipe(Effect.asVoid, Effect.orDie),
      deleteAnchors: (docId, anchorIds) =>
        anchorIds.length === 0
          ? Effect.void
          : db
              .delete(docAnchors)
              .where(and(eq(docAnchors.docId, docId), inArray(docAnchors.anchorId, [...anchorIds])))
              .pipe(Effect.asVoid, Effect.orDie),

      upsertAnchors: (docId, anchors) =>
        anchors.length === 0
          ? Effect.void
          : db
              .insert(docAnchors)
              .values(anchors.map((anchor) => ({ docId, ...anchor })))
              .onConflictDoUpdate({
                target: [docAnchors.docId, docAnchors.anchorId],
                set: {
                  kind: sql`excluded.kind`,
                  text: sql`excluded.text`,
                  position: sql`excluded.position`,
                },
              })
              .pipe(Effect.asVoid, Effect.orDie),
    })
  }),
)

export const DocsReadsLive = Layer.effect(
  DocsReads,
  Effect.gen(function* () {
    const db = yield* Db

    /** Live doc rows matching `where`, ordered by position (byte order, as the keys are built). */
    const selectDocs = (where: SQL | undefined) =>
      db
        .select({
          id: docs.id,
          parentId: entities.parentId,
          projectId: docs.projectId,
          title: entities.title,
          icon: docs.icon,
          position: docs.position,
          restricted: entities.restricted,
          reviewEveryDays: docs.reviewEveryDays,
          ownerUserId: docs.ownerUserId,
          verifiedAt: docs.verifiedAt,
          lastEditedAt: docs.lastEditedAt,
          updatedAt: entities.updatedAt,
          version: entities.version,
          createdAt: entities.createdAt,
          createdBy: entities.createdBy,
          personalOwnerId: docs.personalOwnerId,
          dailyDate: docs.dailyDate,
          properties: docs.properties,
          aliases: docs.aliases,
        })
        .from(docs)
        .innerJoin(entities, eq(entities.id, docs.id))
        .where(and(isNull(entities.deletedAt), where))
        .orderBy(asc(sql`${docs.position} collate "C"`), asc(docs.id))
        .pipe(
          Effect.map((rows) =>
            rows.map((row): DocRow => ({
              id: row.id as DocId,
              parentId: row.parentId as EntityId,
              projectId: row.projectId as ProjectId | null,
              title: row.title,
              icon: row.icon,
              position: row.position,
              restricted: row.restricted,
              reviewEveryDays: row.reviewEveryDays,
              ownerUserId: row.ownerUserId as UserId | null,
              verifiedAt: row.verifiedAt,
              lastEditedAt: row.lastEditedAt,
              updatedAt: row.updatedAt,
              version: row.version,
              createdAt: row.createdAt,
              createdBy: row.createdBy as UserId | null,
              personalOwnerId: row.personalOwnerId as UserId | null,
              dailyDate: row.dailyDate,
              properties: row.properties as DocProperties,
              aliases: row.aliases,
            })),
          ),
          Effect.orDie,
        )

    /** Folder rows matching `where`, live or not, by position (byte order). */
    const selectFoldersAny = (where: SQL | undefined) =>
      db
        .select({
          id: folders.id,
          parentId: entities.parentId,
          projectId: entities.projectId,
          title: entities.title,
          position: folders.position,
          restricted: entities.restricted,
          personalOwnerId: folders.personalOwnerId,
          dailyFolder: folders.dailyFolder,
          createdBy: entities.createdBy,
          createdAt: entities.createdAt,
          updatedAt: entities.updatedAt,
          version: entities.version,
          deletedAt: entities.deletedAt,
        })
        .from(folders)
        .innerJoin(entities, eq(entities.id, folders.id))
        .where(where)
        .orderBy(asc(sql`${folders.position} collate "C"`), asc(folders.id))
        .pipe(
          Effect.map((rows) =>
            rows.map((row) => ({
              id: row.id as FolderId,
              parentId: row.parentId as EntityId,
              projectId: row.projectId as ProjectId | null,
              title: row.title,
              position: row.position,
              restricted: row.restricted,
              personalOwnerId: row.personalOwnerId as UserId | null,
              dailyFolder: row.dailyFolder,
              createdBy: row.createdBy as UserId | null,
              createdAt: row.createdAt,
              updatedAt: row.updatedAt,
              version: row.version,
              deletedAt: row.deletedAt,
            })),
          ),
          Effect.orDie,
        )

    /** Live folder rows matching `where`, by position (byte order). */
    const selectFolders = (where: SQL | undefined) =>
      selectFoldersAny(and(isNull(entities.deletedAt), where)).pipe(
        // Every row is live: the `deletedAt` they carry is null and goes unread.
        Effect.map((rows): ReadonlyArray<FolderRow> => rows),
      )

    /** Version rows matching `where`, newest first, with their JSON content. */
    const selectVersions = (where: SQL | undefined) =>
      db
        .select({
          id: docVersions.id,
          docId: docVersions.docId,
          version: docVersions.version,
          label: docVersions.label,
          kind: docVersions.kind,
          createdBy: docVersions.createdBy,
          createdAt: docVersions.createdAt,
          content: docVersions.content,
        })
        .from(docVersions)
        .where(where)
        .orderBy(desc(docVersions.version))
        .pipe(Effect.orDie)

    return DocsReads.of({
      findDoc: (docId) => selectDocs(eq(docs.id, docId)).pipe(Effect.map(([row]) => row)),

      findFolder: (folderId) =>
        selectFolders(eq(folders.id, folderId)).pipe(Effect.map(([row]) => row)),

      findDeletedFolder: (folderId) =>
        selectFoldersAny(and(eq(folders.id, folderId), isNotNull(entities.deletedAt))).pipe(
          Effect.map(([row]) =>
            row?.deletedAt === null || row === undefined
              ? undefined
              : { ...row, deletedAt: row.deletedAt },
          ),
        ),

      listSiblings: (parentId) =>
        db
          .execute<{ id: string; title: string; position: string }>(
            sql`select e.id, e.title, coalesce(d.position, f.position) as position
              from entities e
              left join docs d on d.id = e.id
              left join folders f on f.id = e.id
              where e.parent_id = ${parentId} and e.type in ('doc', 'folder')
              order by coalesce(d.position, f.position) collate "C", e.id`,
          )
          .pipe(
            Effect.map((result) => result.rows.map((row) => ({ ...row, id: row.id as EntityId }))),
            Effect.orDie,
          ),

      listProjectDocs: (viewer, projectId) =>
        selectDocs(
          and(eq(docs.projectId, projectId), visibilityCondition(viewer, sql`${entities.id}`)),
        ),

      listSpaceDocs: (viewer) =>
        selectDocs(and(isNull(docs.projectId), visibilityCondition(viewer, sql`${entities.id}`))),

      listProjectFolders: (viewer, projectId) =>
        selectFolders(
          and(eq(entities.projectId, projectId), visibilityCondition(viewer, sql`${entities.id}`)),
        ),

      listSpaceFolders: (viewer) =>
        selectFolders(
          and(isNull(entities.projectId), visibilityCondition(viewer, sql`${entities.id}`)),
        ),

      listFolderContents: (folderId) =>
        db
          .execute<{
            id: string
            type: "doc" | "folder"
            parent_id: string
            title: string
            created_by: string | null
          }>(sql`select * from (${folderContents(folderId)}) c order by c.depth, c.id`)
          .pipe(
            Effect.map((result) =>
              result.rows.map((row): TreeItemRow => ({
                id: row.id as EntityId,
                type: row.type,
                parentId: row.parent_id as EntityId,
                title: row.title,
                createdBy: row.created_by as UserId | null,
              })),
            ),
            Effect.orDie,
          ),

      listFolderDocs: (viewer, folderId) =>
        selectDocs(
          and(
            sql`${docs.id} in (select c.id from (${folderContents(folderId)}) c)`,
            visibilityCondition(viewer, sql`${entities.id}`),
          ),
        ),

      listFolderFolders: (viewer, folderId) =>
        selectFolders(
          and(
            sql`${folders.id} in (select c.id from (${folderContents(folderId)}) c)`,
            visibilityCondition(viewer, sql`${entities.id}`),
          ),
        ),

      isInFolder: (id, folderId) =>
        db
          .execute<{ inside: boolean }>(
            sql`with recursive up(id, parent_id) as (
                select e.id, e.parent_id from entities e where e.id = ${id}
                union all
                select e.id, e.parent_id from entities e join up on e.id = up.parent_id
              ) cycle id set is_cycle using visited
              select exists (select 1 from up where up.id = ${folderId}) as inside`,
          )
          .pipe(
            Effect.map((result) => result.rows[0]?.inside === true),
            Effect.orDie,
          ),

      folderPath: (viewer, id) =>
        db
          .execute<{ id: string; title: string | null }>(
            sql`with recursive up(id, parent_id, type, title, depth) as (
                select p.id, p.parent_id, p.type, p.title, 1 from entities p
                where p.id = (select c.parent_id from entities c where c.id = ${id})
                union all
                select p.id, p.parent_id, p.type, p.title, up.depth + 1
                from up join entities p on p.id = up.parent_id where up.type = 'folder'
              ) cycle id set is_cycle using visited
              select up.id,
                case when ${visibilityCondition(viewer, sql`up.id`)} then up.title end as title
              from up where up.type = 'folder' and not up.is_cycle
              order by up.depth desc`,
          )
          .pipe(
            Effect.map((result) =>
              result.rows.map((row): FolderCrumb => ({ id: row.id as FolderId, title: row.title })),
            ),
            Effect.orDie,
          ),

      accessChange: (id, parentId) =>
        db.execute<{ gain: number; lose: number }>(accessChange(id, parentId)).pipe(
          Effect.map((result) => ({
            gain: result.rows[0]?.gain ?? 0,
            lose: result.rows[0]?.lose ?? 0,
          })),
          Effect.orDie,
        ),

      findDocState: (docId) =>
        db
          .select({ ydoc: docs.ydoc, content: docs.content })
          .from(docs)
          .where(eq(docs.id, docId))
          .pipe(
            Effect.map(([row]) => ({
              ydoc: row?.ydoc ?? null,
              content: row?.content ?? null,
            })),
            Effect.orDie,
          ),

      findDocContent: (docId) =>
        db
          .select({
            title: entities.title,
            content: docs.content,
            properties: docs.properties,
            aliases: docs.aliases,
            author: sql<string | null>`coalesce(${docs.lastEditedBy}, ${docs.ownerUserId})`,
          })
          .from(docs)
          .innerJoin(entities, eq(entities.id, docs.id))
          .where(eq(docs.id, docId))
          .pipe(
            Effect.map(([row]) =>
              row === undefined
                ? undefined
                : {
                    ...row,
                    properties: row.properties as DocProperties,
                    author: row.author as UserId | null,
                  },
            ),
            Effect.orDie,
          ),

      findDocNames: (docId) =>
        db
          .execute<{ title: string; aliases: ReadonlyArray<string> }>(sql`
            select e.title, d.aliases from docs d join entities e on e.id = d.id
            where d.id = ${docId} and e.deleted_at is null`)
          .pipe(
            Effect.map((result) => result.rows[0]),
            Effect.orDie,
          ),

      listMentionCandidates: (viewer, docId, phrases, limit) => {
        if (phrases.length === 0) return Effect.succeed([])
        const query = sql.join(
          phrases.map((phrase) => sql`phraseto_tsquery(audit_search_config(), ${phrase})`),
          sql` || `,
        )
        const words = sql.join(
          phrases.map((phrase) => sql`e.search_text ~* ${wordPattern(phrase)}`),
          sql` or `,
        )
        return db
          .execute<{
            id: string
            title: string
            project_slug: string | null
            content: unknown
          }>(sql`
            with q as (select ${query} as tsq)
            select e.id, e.title, ${projectSlugFor(viewer, sql`p.id`, sql`p.slug`)} as project_slug,
              d.content
            from entities e
            join docs d on d.id = e.id
            left join projects p on p.id = d.project_id
            cross join q
            where e.type = 'doc' and e.deleted_at is null and e.id <> ${docId}
              and (numnode(q.tsq) = 0 or e.search @@ q.tsq)
              and (${words})
              and not exists (
                select 1 from "references" r where r.source_id = e.id and r.target_id = ${docId})
              and ${visibilityCondition(viewer, sql`e.id`)}
            order by ts_rank(e.search, q.tsq) desc, e.updated_at desc, e.id
            limit ${limit}`)
          .pipe(
            Effect.map((result) =>
              result.rows.map((row) => ({
                id: row.id as DocId,
                title: row.title,
                projectSlug: row.project_slug,
                content: row.content,
              })),
            ),
            Effect.orDie,
          )
      },

      findDocProjectStatus: (docId) =>
        db
          .select({ status: projects.status })
          .from(docs)
          .leftJoin(projects, eq(projects.id, docs.projectId))
          .where(eq(docs.id, docId))
          .limit(1)
          .pipe(
            Effect.map(([row]) => row?.status ?? null),
            Effect.orDie,
          ),

      listVersions: (docId) => selectVersions(eq(docVersions.docId, docId)),

      findVersion: (docId, versionId) =>
        selectVersions(and(eq(docVersions.id, versionId), eq(docVersions.docId, docId))).pipe(
          Effect.map(([row]) => row),
        ),

      findVersionByNumber: (docId, version) =>
        selectVersions(and(eq(docVersions.docId, docId), eq(docVersions.version, version))).pipe(
          Effect.map(([row]) => row),
        ),

      listCommentIds: (docId) =>
        db
          .select({ id: comments.id })
          .from(comments)
          .innerJoin(entities, eq(entities.id, comments.id))
          .where(and(eq(comments.targetId, docId), isNull(entities.deletedAt)))
          .orderBy(asc(entities.createdAt))
          .pipe(
            Effect.map((rows) => rows.map((row) => row.id as CommentId)),
            Effect.orDie,
          ),

      findComment: (commentId) =>
        db
          .select({
            id: comments.id,
            docId: comments.targetId,
            authorId: comments.authorId,
            anchor: comments.anchor,
            body: comments.body,
            bodyText: comments.bodyText,
            parentCommentId: comments.parentCommentId,
            resolvedAt: comments.resolvedAt,
            editedAt: comments.editedAt,
            createdAt: entities.createdAt,
            version: entities.version,
            assistedBy: comments.assistedBy,
          })
          .from(comments)
          .innerJoin(entities, eq(entities.id, comments.id))
          .where(and(eq(comments.id, commentId), isNull(entities.deletedAt)))
          .pipe(
            Effect.map(([row]) =>
              row === undefined
                ? undefined
                : ({
                    id: row.id as CommentId,
                    docId: row.docId as DocId,
                    authorId: row.authorId as UserId,
                    body: row.body,
                    bodyText: row.bodyText,
                    anchor: row.anchor,
                    parentCommentId: row.parentCommentId as CommentId | null,
                    resolvedAt: row.resolvedAt,
                    editedAt: row.editedAt,
                    createdAt: row.createdAt,
                    version: row.version,
                    assistedBy: row.assistedBy,
                  } satisfies DocComment),
            ),
            Effect.orDie,
          ),

      findCommentTarget: (commentId) =>
        db
          .select({ docId: comments.targetId, authorId: comments.authorId })
          .from(comments)
          .innerJoin(entities, eq(entities.id, comments.id))
          .where(and(eq(comments.id, commentId), isNull(entities.deletedAt)))
          .pipe(
            Effect.map(([row]) =>
              row === undefined
                ? undefined
                : { docId: row.docId as DocId, authorId: row.authorId as UserId },
            ),
            Effect.orDie,
          ),

      findDailyFolder: (scope) =>
        selectFolders(and(dailyFolderScope(scope), eq(folders.dailyFolder, true))).pipe(
          Effect.map(([row]) => row),
        ),

      findDailyNote: (scope, date) =>
        selectDocs(and(dailyScope(scope), eq(docs.dailyDate, date))).pipe(
          Effect.map(([row]) => row),
        ),

      listPersonalDocs: (ownerId) => selectDocs(eq(docs.personalOwnerId, ownerId)),

      listPersonalFolders: (ownerId) => selectFolders(eq(folders.personalOwnerId, ownerId)),

      projectDailyNotes: (projectId) =>
        db
          .select({ enabled: projects.dailyNotes })
          .from(projects)
          .where(eq(projects.id, projectId))
          .pipe(
            Effect.map(([row]) => row?.enabled ?? false),
            Effect.orDie,
          ),

      findTimezone: (userId) =>
        db
          .select({ timezone: userProfiles.timezone })
          .from(userProfiles)
          .where(eq(userProfiles.userId, userId))
          .pipe(
            Effect.map(([row]) => row?.timezone ?? "UTC"),
            Effect.orDie,
          ),
      listAnchors: (docId) =>
        db
          .select({
            anchorId: docAnchors.anchorId,
            kind: docAnchors.kind,
            text: docAnchors.text,
            position: docAnchors.position,
          })
          .from(docAnchors)
          .where(eq(docAnchors.docId, docId))
          .orderBy(asc(docAnchors.position))
          .pipe(Effect.orDie),

      listVisibleDocsTitled: (viewer, titles) =>
        Effect.gen(function* () {
          if (titles.length === 0) return []
          const lower = titles.map((title) => title.toLowerCase())
          const rows = yield* selectDocs(
            and(
              or(
                inArray(sql`lower(${entities.title})`, lower),
                sql`exists (select 1 from unnest(${docs.aliases}) as a(alias) where lower(a.alias) in ${lower})`,
              ),
              visibilityCondition(viewer, sql`${entities.id}`),
            ),
          )
          if (rows.length === 0) return []
          const paths = yield* db
            .execute<{ id: string; folders: string[] }>(
              sql`select e.id, ${folderTitles(viewer, sql`e.id`, sql`''`)} as folders
                from entities e where e.id in ${rows.map((row) => row.id)}`,
            )
            .pipe(Effect.orDie)
          const byId = new Map(paths.rows.map((row) => [row.id, row.folders]))
          return rows.map((row): TitledDocRow => ({ ...row, folders: byId.get(row.id) ?? [] }))
        }),

      listVisiblePlacesTitled: (viewer, titles) => {
        if (titles.length === 0) return Effect.succeed([])
        const lower = titles.map((title) => title.toLowerCase())
        // A file sits where the doc it is attached to does; one whose item is gone is not named.
        return db
          .execute<{
            id: string
            type: "folder" | "file"
            title: string
            parent_id: string
            project_id: string | null
            folders: string[]
          }>(
            sql`select e.id, e.type, e.title, e.project_id,
                case when p.type = 'doc' then p.parent_id else e.parent_id end as parent_id,
                ${folderTitles(viewer, sql`case when p.type = 'doc' then p.id else e.id end`, sql`''`)} as folders
              from entities e
              join entities p on p.id = e.parent_id and p.deleted_at is null
              where e.type in ('folder', 'file') and e.deleted_at is null
                and lower(e.title) in ${lower}
                and ${visibilityCondition(viewer, sql`e.id`)}`,
          )
          .pipe(
            Effect.map((result) =>
              result.rows.map((row): TitledPlaceRow => ({
                id: row.id as EntityId,
                type: row.type,
                title: row.title,
                parentId: row.parent_id as EntityId,
                projectId: row.project_id as ProjectId | null,
                folders: row.folders,
              })),
            ),
            Effect.orDie,
          )
      },
    })
  }),
)
