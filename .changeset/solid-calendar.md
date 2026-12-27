---
"@audit/web": minor
"@audit/server": minor
---

The calendar is back in the new interface, as a component: month, week, day and agenda views; a list of your, your teams', your projects' and shared calendars with their colours, each shown or hidden; new events by a click, a drag or the keyboard, and events moved and resized by dragging or with Alt+arrows. Repeating events ask whether a change is for this event, this and the following ones or all of them. The view and the day are in the address and the view is remembered. An event opens in a dialog and on its own page, with its time and time zone, repeat, calendar, people and their answers, reminders, what it is scheduled for and a description written in the app's editor. Every project has its calendar as a project view, with its tasks on their due dates; a task shows the events scheduled for it; a task's menu schedules one; notifications, `[[event]]` links, embeds and the palette open events. Your feed address and task due dates are in your settings, a project's calendars in the project's settings. Only what you may change is offered.

Components get the app's rich text editor and reader through `context.richText` (`RichTextEditor` and `RichText` for Solid), `Scoped` for their own markup inside dialogs and popovers, and `host.people.teams(viewerId)` on the server.
