---
"@audit/server": major
---

The calendar is now a component that comes with the server, instead of a part of it. The owner turns it on and off under **Admin → Components**, like Mail.

**Stop every running server before you upgrade.** The upgrade moves the calendar's data to a new place in the database, and an old server still running would not find it. Start the new version only once all old ones are stopped.

If your workspace uses the calendar (it has an event, a personal or team calendar, or someone's feed address), it stays on after the upgrade and nothing is lost:

- Every calendar, event, invitation, answer and reminder stays as it was. Reminders that were waiting are sent once, at their time.
- Feed addresses (`/ical/<token>.ics`) keep working, at the same address.
- Old links to `/calendar` and `/p/<key>/calendar`, in bookmarks, emails and notifications, open the calendar's new page.
- The assistant can no longer list or create events, nor suggest an agenda or summarize the week. A proposal to create an event that was still waiting is refused when someone approves it.
- Scripts using the API must change address: `/api/calendars`, `/api/events` and `/api/me/ical-feed` are now under `/api/components/calendar/…`, and `/api/projects/<id>/calendar` is gone (use `GET /api/components/calendar/tasks?from=&to=&projectId=`). The routes are listed in `docs/components/calendar.md`.

If your workspace does not use the calendar (only the calendars every project got), it is installed but off after the upgrade, as in a new workspace. Nobody sees a calendar until the owner turns it on; the project calendars are kept for that day. Nothing else changes.

While the calendar is off, its pages, events, reminders and feed addresses stop, and come back as they were when it is turned on again. Purging it deletes its calendars, events and feed addresses for good, and nothing else. The admin guide has a new page about it, and the component guide uses the calendar as its full example.
