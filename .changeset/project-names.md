---
"@audit/server": major
---

Projects no longer have keys. A project's address comes from its name, and tasks are named the way
GitHub names issues.

- **Addresses from the name.** `Engineering` is at `/p/engineering`, `São Paulo` at
  `/p/sao-paulo`; letters of other scripts stay as they are. When two projects give the same
  address, the newer one is `engineering-2`. The upgrade gives every project its address, oldest
  project first.
- **Tasks are `engineering#34`**, and `#34` inside their own project. Everything else in a project
  is named by its path: `engineering/Onboarding`. Writing `engineering/` or `engineering#` in
  search, the palette or a picker searches only that project.
- **Old key links no longer work.** `/p/ENG/…` answers like any unknown address, and nothing
  finds a project or task by its old key. Update bookmarks, links in other tools and saved
  searches.
- **Renaming a project changes its address**, and the old address keeps leading there until
  another project takes that name.
- **Links and mentions keep working.** They are stored by id, so after the upgrade they open the
  same item and show its new name, also after later renames. Notifications show the current name
  as well. Text that still says `ENG-34` without being a link stays as plain text: it no longer
  points at the task. Entries in the audit log keep the names they were written with. GitHub
  suggestions found under old keys are offered again when the issue next changes.
- **Private projects stay private.** Someone who may read a doc, task or board of a restricted
  project without seeing the project gets neither its name nor its address: they see "Private
  project" and `#34`, and open the item by its id.
- **Deleting a project** is confirmed by typing its name.

**Scripts using the API** have to change:

- Projects have `slug` instead of `key`, and creating one no longer takes a key.
  `GET /api/projects/key/{key}/board` is now `GET /api/projects/at/{address}/board`, and
  `GET /api/projects/at/{address}` finds a project by its address or an old one.
- Tasks have `number` and `ref` (`engineering#34`) instead of `key`. `ref` and `projectSlug` are
  `null` when the caller may read the task but not see its project.
- Task notifications carry `projectId`, `number` and `ref` instead of `taskKey`.
- Live updates use the scope `project:<project id>` instead of `project:<KEY>`.
- Quick find takes an optional `projectId`, for `#34` typed inside a project.

**Components** have to change:

- `host.tasks.findByKey` is now `host.tasks.findByRef(userId, "engineering#34")`.
- `TaskSummary` has `ref` and `number` instead of `key`; `ref` is `null` for a task whose project
  the person may not see. `ProjectSummary` has `slug` instead of `key`.
- Make and read task names with `@audit/component-sdk/refs` (`taskRef`, `shortTaskRef`,
  `parseTaskRef`, `findTaskRefs`), never by hand. Store task ids, not names: a name changes with
  its project's.
