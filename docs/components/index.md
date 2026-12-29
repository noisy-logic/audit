# Components

A component adds a feature to Audit: a page, a kind of item, a link to an outside service, a
background job. Mail, Calendar and GitHub are components. You write one as a small folder of
TypeScript and SQL, build it into a zip, and the workspace owner installs it.

This guide is for people who have never seen Audit's code. It explains the ideas first, then
shows one small, complete component, then lists everything a component can use.

## The pages

1. [Your first component](first-component.md): a component that greets people, from an empty
   folder to a running server.
2. [The manifest](manifest.md): `audit-component.json`, every field.
3. [The server API](server-api.md), by task: store data, act for a person, own an item type, react
   to changes, link to outside things, settings and secrets, offer a service.
4. [Testing](testing.md): fast tests without the app, and tests against a real server.
5. [Publishing and updating](publishing.md): building, versions, migrations, updates.
6. [Troubleshooting](troubleshooting.md): the errors you will meet, word for word, and what they
   mean.
7. [The web API](web-api.md): its pages, panels, blocks and cards, and what the app draws for it.
8. [Interface kit](kit.md): the components the app's screens are made of.

For a complete example, read [Calendar](calendar.md): an official component, with its server and
browser halves, on the same API.

The web half of a component (its pages, panels, blocks and cards) is in [the web API](web-api.md).

## What a component is

A component is a package with a manifest. The manifest, `audit-component.json`, says what the
component is and everything it adds: its item types, its settings, its jobs, the events it
listens to, the links it understands. Before installing, the owner inspects the package: the
server shows its manifest, its hash and each permission it asks for, explained, and installs only
that package with the permissions the owner accepted ([Install](publishing.md#install)).

The package may hold a server module. The server loads it and calls two functions:

- `register(host)` records handlers: routes, jobs, event handlers, link providers. It must not do
  any I/O and must not be `async`.
- `activate(host)` starts work. It may call the host and may return a function that stops the
  work again.

The `host` is everything the component reaches of Audit: its own database schema, the people,
the app's tasks, docs and chat, notifications, search and more. A component never imports the
app's code. It talks to the app only through the host, so it keeps working across app versions
that its manifest allows.

What the code registers must match what the manifest declares. If a component registers a job
the manifest does not list, or lists one it never registers, it does not start, and the error
says which.

## The trust model

A component runs inside the server process, with the server's full rights. There is no sandbox.
Install only components you would let change the server itself. This is decision
[0004](../decisions/0004-components.md). Its permissions (`content.read_all`, `assistant`,
`network`) are checked by the host API, not a sandbox: they tell the owner what it means to do.

The host still makes the right thing easy and keeps one component's failure from hurting others:

- Every call into a component has a time limit. A route that hangs answers 504; a job that hangs
  is stopped and retried.
- A component that throws is logged with its id. The server and the other components keep
  running.
- A component acts for a person only through a handle the host gives it: the person signed in to
  a request, or a delegation the person agreed to. Whatever it does as that person is checked
  against that person's rights, and the audit log shows that the component did it.
- Its tables live in its own schema, `component_<id>`. Core's tables are reached through the host's
  services, which apply core's rules.
- What it learns about outside things (an issue's title, a label) is shown to each person only
  when that person may see it, and is never stored by Audit.
