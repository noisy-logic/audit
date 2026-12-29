# Calendar

The calendar is a component that comes with the server. When the workspace owner turns it on,
everyone sees **Calendar** in the sidebar and in each project. When it is off, the calendar, its
events and its notifications are hidden from everyone, and nothing is lost: they come back when it
is turned on again. See [the calendar for admins](../admin/calendar.md).

## Calendars

- **Your own calendar**: only you manage it. Others see its events only when you invite them.
- **Team calendars**: for a team, made by someone who may manage teams. The team's members see
  them and add events to them.
- **Project calendars**: every project has one, made with the project. Everyone who can see the
  project sees it, beside the project's tasks on their due dates. It carries the project's name,
  and follows it when the project is renamed, until you give the calendar a name of your own.
  Each project calendar gets a colour of its own.

Each calendar has a name and a colour. Its menu holds **Settings**, **Import .ics**, the feed link
and **Delete**. Deleting a calendar deletes its events with it.

## Events

- A title (1 to 300 characters), a start and an end, or a whole day or several days. A location and
  a description are optional.
- **Repeating**: every day, week, month or year, on chosen weekdays, or by a rule you write
  (`FREQ=WEEKLY;BYDAY=MO,WE`), until a date, a number of times or forever. A repeating event keeps
  the same time of day in its own time zone, also across daylight saving time.
- **Changing one occurrence**: you choose whether the change is for **This event**, **This and
  following events** or **All occurrences**. Deleting asks the same.
- **Links**: an event can link to tasks, docs and chat threads. **Link a task or doc**, in the
  event's form and in its details, searches what you may open; a link opens its item, and **×**
  removes it. The task or doc lists the event under what links to it. People see only the links to
  items they may open. In a doc, `[[Event title]]` links to an event and `![[Event title]]` embeds
  it.
- Events show in search, by their title, description and location, for everyone who may see them.

## Finding your way

- **Views**: month, week, day and agenda; phones open on the agenda. The view and the day you look
  at are in the address, so a link shows the same, and the calendar remembers your view.
- **Go to a date** (the calendar icon beside the arrows) opens a month to pick any day from.
- **On a phone**, titles in the week are shortened with "…" rather than split in the middle of a
  word, and the month shows each event as a coloured mark. Tap a day's number to see its events.
- **A project's calendar** is one of the project's views, with Board and List, in the sidebar and
  behind **More** on a phone. Switching project from the top bar keeps you on the calendar.
- **Home** shows your next events of today and tomorrow and the invitations waiting for your
  answer, with a link to the calendar. When you have neither, it says so in one line.
- **Offline**, a calendar you already looked at keeps showing its events. A calendar the browser
  has not stored yet says so, and opens by itself once you are back online.
- **Busy days**: a day shows three rows of all-day events and tasks, then **+N more**; the tasks
  due on one day share one chip ("12 tasks due"), always in the top row. Both open that day's list, so
  the hours stay in view. Events at the same time overlap a little, each title where it starts.
  In the agenda, a day's events come first and its tasks are one row that opens. A task shows its
  title first, then its number: `#76` in its project's calendar, `engineering#76` where projects
  mix.
- **Making events**: click or drag on empty time (a day in the month view), press **c**, or use
  **New event**. A new event starts at the next full hour of your day. Closing it with something
  typed (Escape, the X or a click outside) asks **Discard changes?** first. In a task's page,
  panel or menu, **Schedule an event** opens the form over the task, with the task's title, its
  project's calendar and the task named under **Scheduled for**; after **Save** you are where you
  were.
- **Moving events**: drag an event to another time or day, or drag its lower edge to change its
  end. From the keyboard, the calendar is one Tab stop: the arrows go from day to day and event to
  event, Alt+arrows move the event, Alt+Shift+Up or Down change its end, and the new time is read
  out. Enter opens it; Shift+F10 opens its menu.
- **Keys**: **t** today, **j** and **k** forward and back, **m**, **w**, **d** and **a** for the
  views. **Calendar keys**, under the list of calendars, lists them all.
- **Short of room** (a narrow window, a tablet), the list of calendars opens as a sheet from
  **Show calendars**, so the events come first.
- **Your settings**: under **Settings → Calendar**, whether task due dates show and your feed
  address. A project's calendars are named and coloured in the project's settings.
- Only what you may change is offered: in a calendar you can only read, events do not move and
  there is no **Edit**.

## Invitations

Invite people or whole teams to an event. They get an inbox notification, see the event in their
own calendar even without access to its calendar, and answer **Going**, **Maybe** or **Not going**,
on the event or right on their home. An answer given on home can be undone from its notice, or
changed on the event. When the event changes, they are told. When you take someone off the list,
they no longer see the event.

## Reminders

An event can have up to 10 reminders, from 0 minutes to one week before it starts. Each reminder
reaches the people invited by name (not the members of an invited team), as an inbox notification,
and by push or email if they asked for those in their notification settings.

- A reminder follows the event: when the event moves, the reminder moves with it, and a deleted
  event reminds nobody.
- A reminder that fell due while the server or the calendar was off arrives when they are back,
  unless the event is already over.
- If a repeating event would skip more than 50 occurrences in a row (for example, all of them
  deleted), its reminders stop until the series is changed.

## Subscribing from another app

You can follow your calendar in another app (Apple Calendar, Google Calendar, Thunderbird, a phone)
through a private feed address of the form `https://<your workspace>/ical/<token>.ics`.

- **Regenerate feed link** makes a new address and shows it once. Copy it into the other app. The
  previous address stops working at once.
- The address is a password: anyone who has it can read your events. If it leaks, regenerate it.
- **Turn off feed link** stops the address until you make a new one.
- The feed holds the events you can see now, in every calendar, with their repeats and changed
  occurrences. Events you lose access to leave it.
- The address also stops working when you sign out everywhere, when your account is deactivated,
  when your password sign-in is removed or another sign-in takes the account over, and while the
  calendar is off. After any of these but the last, make a new one.

## Import and export

- **Import .ics** adds the events of an `.ics` file to a calendar: at most 1,000 events and
  2,000,000 characters per file. A file holding an event the calendar would refuse is refused as a
  whole.
- **Export** downloads one calendar's events as an `.ics` file. A repeating event is one series
  with its exceptions.
- Your personal data export includes the events you created.
