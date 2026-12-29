# Calendar

The calendar is an official component that comes with the server, in its bundled components folder
(`COMPONENTS_DIR`). It is managed like any component, by the workspace **owner** under
**Admin → Components** (see [Components](components.md)); this page says what that means for the
calendar. What people see is in the [user guide](../user/calendar.md).

## Turning it on

- **A new workspace** has it only if the owner chose it at setup. Later, install it from the
  official components under **Admin → Components**; it asks for your password again.
- **An upgraded workspace** has it on if the calendar was in use: any event, a calendar that is not
  a project's, or a feed address. Otherwise it is installed and off.

Once on, everyone sees **Calendar** in the sidebar and in each project. Every project gets its
calendar, also the projects made while the calendar was off.

## Turning it off

**Disable** stops the calendar for everyone, and keeps everything:

- its pages and routes answer as if it did not exist, and calendars and events are hidden from
  search, links, backlinks and the inbox;
- every feed address answers 404;
- no reminder is sent. A reminder that falls due meanwhile is sent once the calendar is on again,
  unless its event is over by then.

**Enable** brings all of it back as it was, the same feed addresses included.

Starting the server with `COMPONENTS=false` (safe mode) has the same effect while it runs.

## Uninstalling and purging

**Uninstall** removes its code, as **Disable** does, and keeps its data. Installing the bundled
package again finds everything.

**Purge**, after uninstalling, deletes for good:

- every calendar and event, with their invitations, answers, reminders and repeat exceptions;
- the comments, links and access grants on them;
- every feed address;
- the calendar's notifications (invitations, changes, reminders) and everyone's settings for them;
- its database schema, `component_calendar`.

Tasks, their due dates and everything else in the workspace stay. Type `calendar` to confirm. At
the next start the server installs the bundled calendar again, empty and off.

## The feed address

Each person can make a private feed address, `<AUDIT_URL>/ical/<token>.ics`, to follow their
calendar in another app. The server keeps only a SHA-256 hash of the token. An address stops
working when:

- its person makes a new one or turns it off;
- its person signs out everywhere, is deactivated, has their password sign-in removed, or another
  sign-in takes their account over. This also holds while the calendar is off or uninstalled;
- the calendar is disabled, uninstalled or the server runs with `COMPONENTS=false` (it works again
  once the calendar runs);
- the calendar is purged.

The feed holds only what its person may see at that moment.

## Upgrading from a version with the built-in calendar

Up to version 2.1 the calendar was part of the server. Upgrading moves it into the component, once,
without changing any data:

1. The database migration moves the calendar's tables into the schema `component_calendar`, with
   every row, id and grant, and moves the feed tokens and the queued reminders there too.
2. At start, before the server answers requests, it installs the bundled calendar package, records
   its first migration as applied, and turns it on where the calendar was in use. The audit log
   records `component.adopted`, by the system.
3. The calendar queues the moved reminders again; none is sent twice, none is lost.

Afterwards:

- feed addresses keep working, at the same address;
- the old pages `/calendar` and `/p/<address>/calendar`, in bookmarks, emails and notifications, lead to
  the calendar's page while it is on;
- the calendar's API moves from `/api/calendars`, `/api/events` and `/api/me/ical-feed` to
  `/api/components/calendar/…`, and `/api/projects/<id>/calendar` is gone: the calendar answers
  `GET /api/components/calendar/tasks?from=&to=&projectId=` instead;
- the assistant can no longer list or create events, nor suggest an agenda or summarize the week;
  an open proposal to create an event is refused when approved.

**Stop every server before upgrading.** An old server still running would write to tables that are
no longer where it expects them. Start the new version only once all old ones are stopped; several
new servers may then start together, and the calendar is taken over once.

If the start stops between the migration and the take-over, the next start finishes it. If an
uploaded package already uses the id `calendar`, the take-over is refused and the server starts
without the calendar; see [Components](components.md#enable-disable-uninstall-purge).
