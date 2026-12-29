# 0005 — The interface is rebuilt with SolidJS

Status: accepted · 2026-12-26

## Context

The web interface was a React app (`apps/web`, the kit in `packages/ui`) with its features
hard-coded into it. The app is becoming a small core plus components, each able to bring its own
screens, auth providers and settings, and its interface is moving to SolidJS 1.9 with a component
kit modelled on a dashboard layout. Porting React screens one by one would have kept two
interfaces, two kits and two component runtimes alive for the whole move.

## Decision

**The React interface is deleted before the SolidJS one is built.** What survives:

- `packages/web-core`: the browser logic every interface shares, without any framework: the API
  client, realtime, collaboration and unsynced edits, drafts, queries and cache updates, search,
  shortcuts, formatting, the editor extensions, entity actions as data, picker sessions, the graph
  canvas and the service worker helpers.
- `apps/web`: `index.html`, the public assets, the service worker and the Vite and PWA
  configuration, where the SolidJS app is built. Until its shell arrives the build is one plain page
  that says the interface is being rebuilt and that the API works.
- Mail's browser logic, as plain modules in `components/mail/src/web`; Mail ships its server half
  only.
- `@audit/component-sdk` keeps its server half and the manifest. The web half (what a component's
  bundle may render, and the modules it shares with the app) returns with the SolidJS kit.

Between this change and the SolidJS shell there is no interface to sign in to: the server and API
tests carry the proof.

### End-to-end specs

The Playwright specs stay as the contract for the new screens, written against roles, names and
labels rather than the old markup. `apps/web/e2e/pending.ts` lists each spec whose screen does not
exist yet; Playwright skips them and a test fails when a listed spec is missing. A change that
brings a screen takes its specs off the list; the list is empty once the last screen is in.

### Translations kept for the rebuild

Every Spanish and Brazilian Portuguese string of the old interface stays in the catalogs, so the new
screens need no new translations where they say the same thing. `lingui extract` never drops a
message whose source is gone: it keeps it, with its translations, as an obsolete entry (`#~`) of
each `.po` file, and when a source uses the same message again, `bun run i18n:extract` brings it
back with the translations it had. `bun run i18n:compile` leaves the obsolete
entries out, so nobody downloads strings of screens that do not exist.

The rule: **never run `lingui extract --clean`** (and add no script that does) until the last
SolidJS screen is in. The change that empties `apps/web/e2e/pending.ts` runs `lingui extract
--clean` once, which drops the strings no screen took back.

## Consequences

- A workspace upgraded to this version has no web interface until the SolidJS shell lands in a
  later release; integrations and scripts use the API as before.
- Old screens can still be read in the history, in any commit before this change (`v2.1.0`, say).
- `bun run test:web-coverage` measures `packages/web-core/src`, the logic the new interface reuses.

## Update: the shell and the board

The first SolidJS screens are in: sign-in and the pages around it, the shell (sidebar, top bar,
palette, phone bar), the projects list and the board with its task panel. "/" opens Projects until
there is a home screen. Their specs (board, shell, the board parts of the context menu, focus,
setup, sign-up and invite) are off the pending list; what they said about screens still to come
(chat, calendar, docs) moved into those screens' specs, and the administrator's side of sign-up
uses the API until the admin console is back.

## Update: every screen is in

The interface is complete: home, inbox, search, My tasks, projects, docs, chat, settings, admin, the
component store and the screens of the bundled components. `apps/web/e2e/pending.ts` and the test
around it are gone, and `lingui extract --clean` has run once, as said above.

What the app decided for itself on the way, where Solid or its libraries leave it open:

- **A page once drawn stays.** Solid 1.9's `Suspense` shows its fallback again whenever something in
  it waits for a first answer. The boundary around a page waits for its first draw only
  (`apps/web/src/lib/stay-shown.tsx`), as in Solid 2.
- **A part whose code cannot be fetched offline waits** instead of failing the page around it. The
  app imports `lazy` from `apps/web/src/lib/lazy.ts`; the linter refuses Solid's own.
- **Query data in a component's store is a copy** (`apps/web/src/lib/query-store.ts`): Solid hangs
  what follows a store on its objects, and the cache's own would have held every page that read them.
- **Two patches** (`patches/`): `@tanstack/solid-query` does not suspend for a refetch of data it has
  (TanStack/query#11230), and each mount of a `solid-js` lazy component loads for itself. Both go
  when the libraries do the same.
- **Messages only the server says** (emails, notifications, permissions) have a catalog of their own
  (`packages/i18n/src/locales/<locale>/server.po`), so no browser downloads them.
