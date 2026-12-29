# An official component: Calendar

The calendar in `components/calendar` is a full component written on the same public API as yours.
It was part of the server until it moved out, so it also shows what it takes for a component to
own items, notifications, public addresses, background work and personal data. Read it beside
this page; every file is short.

## The folder

```text
components/calendar/
  audit-component.json    the manifest
  migrations/0001_calendar.sql
  src/
    server.ts             the package's server entry: defineComponent(createCalendarServer())
    component.ts          register and activate
    routes.ts             its routes and public paths
    calendar.ts           the rules: calendars, events, repeats, invitations, links, import
    items.ts              its item types for core: pages, search text, [[links]]
    reminders.ts          the reminder job
    feed.ts, ics.ts       the iCal feed and .ics files
    store.ts              SQL on its own schema
    assistant.ts, seed.ts, words.ts, types.ts, recurrence.ts, text.ts, http/
    web/                  its browser logic, without any interface framework
  test/                   tests on the test host and on a real server
```

## The manifest

The parts of [`audit-component.json`](manifest.md) worth reading:

- `permissions`: `members.read` (attendees), `content.read` and `content.write` (events are items
  people read and write through core's checks) and `notifications`.
- `contributes.itemTypes`: `calendar` (a container: its events are under it) and `event`, both
  searchable. Each says how core finds, opens and indexes them in `src/items.ts`.
- `contributes.notifications`: `event_invited`, `event_changed`, `event_reminder`. Each person
  chooses in their settings how each one reaches them.
- `contributes.events`: it listens to `ProjectChanged` as a durable event, so every project gets a
  calendar, also those made while it was off, and it announces `event.changed` and
  `calendar.changed`.
- `contributes.jobs`: `reminder`, one job per upcoming reminder.
- `contributes.aliases`: `/ical/:file` (the feed) and `/calendar`, `/p/:slug/calendar` (its pages
  from before it was a component, `:slug` being the project's address, which now lead to
  `/x/calendar/`). An alias answers only while the component runs.
- `contributes.personalData` and `sessionlessAccess`: attendee rows and sent reminders go with
  their person; the feed token is a way in without a session, so core deletes it when the person
  signs out everywhere or loses their account, also while the calendar is off.
- `contributes.itemLinks`: an edited occurrence names its series, so retention keeps or purges a
  series with its exceptions.
- `itemTypes[].bare` and `notifications[].bare`: the names it had as part of the server (`event`,
  not `calendar:event`), kept so the data and links it took over still match. Only a bundled
  component taking over a built-in feature may do this.

## The server half

`register(host)` (in `src/component.ts`) only records things: the item types, the routes, the
`reminder` job, the `ProjectChanged` handler, the person's export and the demo data. It does no
I/O. `activate(host)` queues again the reminders it found when it took over the built-in calendar.

What to look at, by the [server API](server-api.md)'s tasks:

- **Act for a person.** Every route gets `person`, a handle that acts as the signed-in member:
  creating an event is `tx.items.create(person, …)` inside `host.transaction`, so core checks
  their rights and the audit log shows them. Who may read an event is core's answer (`host.items.readableSql`), used in SQL.
- **Own an item type.** `src/items.ts`: an event opens on its day (`startsAt`), its description
  is its text and its references (`content`), and `[[Title]]` in a doc can name a series
  (`named`, `namedByTitle`).
- **Notify.** `host.notifications.send` with a `path` below the calendar's page and a `groupKey`,
  so a reminder sent twice after a crash shows once.
- **Jobs.** A reminder job checks, when it runs, that its occurrence is still the series' next
  start and that the reminder still exists, so moving or deleting an event never has to find old
  jobs. `reminders_sent` keeps one reminder per person and occurrence.
- **Live updates.** `host.realtime.publish({ to: "readers", itemId }, "event", ids)` reaches the
  open tabs of everyone who may read the event, with ids only.
- **Public paths.** `host.http.hook("GET", "/ical/:file", …)` serves the feed; the token in the
  address is its only credential, and only its hash is stored.

## Its routes

Under `/api/components/calendar`, for signed-in members; bodies and answers are JSON with dates as
ISO 8601 text, and a refusal is `{ "error": { "code", "message", "field"? } }`:

| Method  | Path                                      | What it does                                            |
| ------- | ----------------------------------------- | ------------------------------------------------------- |
| `GET`   | `/calendars`                              | The calendars the person sees                           |
| `POST`  | `/calendars`                              | A new calendar: own, a team's (`teamId`) or a project's |
| `PATCH` | `/calendars/:calendarId`                  | Rename or recolour (`version`)                          |
| `POST`  | `/calendars/:calendarId/delete`           | Delete it with its events                               |
| `GET`   | `/calendars/:calendarId/export`           | Its events as an `.ics` file                            |
| `POST`  | `/calendars/:calendarId/events`           | A new event                                             |
| `POST`  | `/calendars/:calendarId/import`           | Import an `.ics` text (`ics`)                           |
| `GET`   | `/events?from&to`                         | Occurrences in a window of at most a year               |
| `PATCH` | `/events/:eventId`                        | Change this, following or all occurrences (`scope`)     |
| `POST`  | `/events/:eventId/delete`                 | Delete this, following or all occurrences               |
| `POST`  | `/events/:eventId/rsvp`                   | Answer an invitation (`response`)                       |
| `POST`  | `/events/:eventId/links`, `/links/unlink` | Link a task, doc or thread, or unlink it                |
| `GET`   | `/tasks?from&to&projectId`                | Tasks due in the window, the person may see             |
| `GET`   | `/feed`                                   | Whether the person has a feed address                   |
| `POST`  | `/feed`                                   | A new feed address, shown once                          |
| `POST`  | `/feed/disable`                           | No feed address                                         |

Its public paths: `GET /ical/<token>.ics` (the feed), and `/calendar` and `/p/<address>/calendar`,
which lead to `/x/calendar/` with the event, day and project they named.

## The browser half

`src/web` is plain TypeScript: no interface framework, no imports from the app. The interface
that shows the calendar's page passes a `CalendarHost` (`src/web/host.ts`): `fetch` for the
calendar's own routes, the reader's locale, notices, the clipboard, the address of its pages and
live updates. On it:

- `api.ts` calls `/api/components/calendar/…`, turns ISO dates into `Date`s and keeps the query
  keys under `["calendar"]`;
- `model.ts`, `dates.ts` and `drag.ts` lay events out on month, week, day and agenda grids, edit
  repeat rules and handle drags;
- `actions.ts` holds the event and calendar menus as data, and `live.ts` refreshes the cache on
  `event` and `calendar` updates;
- `i18n.ts` has its own texts in English, Spanish and Brazilian Portuguese.

The types both halves share are in `src/types.ts`.

## Taking over a built-in feature

Only bundled packages can do this, and only for the ids reserved for built-in features. A core
migration moved the old tables into `component_calendar` and a code step at start installed the
package, recorded `0001_calendar.sql` as applied and turned it on where the calendar was in use.
A database nobody had set up drops what that migration made at start; fresh workspaces that choose
the calendar run the same `0001_calendar.sql`, so both end with the same schema, which
`bun run test:upgrade` checks. The admin side is in [Calendar for admins](../admin/calendar.md).

## Its tests

- `test/calendar.test.ts`, `reminders.test.ts`, `assistant.test.ts` run on the test host from
  `@audit/component-sdk/testing` (see [Testing](testing.md)), in milliseconds.
- `test/server.test.ts`, `lifecycle.test.ts`, `feed-access.test.ts` start a real server with the
  built package: rights by role, search, the feed over HTTP, disable, enable, uninstall, purge,
  safe mode and two servers starting at once.
- `test/web` tests the browser modules with a fake `CalendarHost`.
