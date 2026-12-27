# Upgrade from 2.x to 3

Version 3 has a new interface, and the calendar, the assistant and the graph are now components: a
workspace runs only what it uses. Your data stays, but the upgrade moves it, and there is no way
back except a backup.

## Before you start

1. **Take a backup** and copy it off the server; see [Backups and upgrades](/operations/backups-and-upgrades).
   Keep `AUDIT_SECRET_KEY` with it.
2. **Upgrade to the last 2.x release** first, if you are on an older one.
3. **Tell people the links change.** Projects are named by their name instead of a key: `/p/ENG/board`
   becomes `/p/engineering/board`, `ENG-34` becomes `engineering#34`. Links inside docs, tasks and
   messages follow by themselves; bookmarks and links in other tools do not.
4. **Look at what you run beside it:**

   | If you use                                                    | Then                                                                                                                   |
   | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
   | A model server on your own network (Ollama, vLLM)             | Replace `AI_ALLOW_PRIVATE_BASE_URL` with `COMPONENT_PRIVATE_HOSTS`, such as `assistant=ollama:11434`                   |
   | Scripts on the API                                            | Calendar, assistant and graph addresses moved under `/api/components/…`, and projects have a `slug` instead of a `key` |
   | Components of your own, or from someone else                  | They need manifest version 2; older ones are refused. See [Writing a component](/components/)                          |
   | An identity provider or your own service that signs people in | Nothing changes by itself; [sign-in providers](/admin/sign-in) are new and optional                                    |

## Upgrade

1. **Stop every running server.** An old one beside the new one would look for its data where it no
   longer is.
2. Start version 3:
   - **Docker Compose:** `git pull`, then `docker compose -f deploy/compose.yml up --build -d`.
   - **Coolify:** the image has a new address, `ghcr.io/noisy-logic/audit`, and the template runs the
     tag `3`; see [Install on Coolify](/install/coolify#choose-the-image-version). Stop the resource,
     then deploy it.
3. The server changes the database when it starts, which can take a few minutes in a large workspace.
   `/readyz` answers once it is done.

## After it

- **Admin → Components** lists the calendar, the assistant and the graph. What the workspace used is
  on, the rest is installed and off.
- If you use semantic search, run **Reembed** once on the assistant's admin page.
- Doc upkeep by the assistant is each person's own choice now, and starts off for everyone.
- The assistant no longer creates or lists calendar events.

## Going back

Stop version 3 and restore the backup into an empty database with the 2.x release it was taken
from. What was changed in between is lost.
