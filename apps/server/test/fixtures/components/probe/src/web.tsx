/**
 * The probe's web module: a page, a note page, settings panels, a slash command, a doc block and a
 * badge, each as small as it can be, for the web host's end-to-end test. Its own classes carry the
 * `x:` prefix; the kit and the page parts come from the app.
 */
import {
  defineWeb,
  PageHeader,
  SettingsCard,
  useHost,
  type ComponentDocBlockProps,
  type ComponentPageProps,
  type WebHost,
} from "@audit/component-sdk/web"
import { Button } from "@audit/ui/button.tsx"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { lazy, useEffect, useState } from "react"

interface Note {
  readonly id: number
  readonly body: string
}

const notesOf = async (host: WebHost): Promise<ReadonlyArray<Note>> =>
  (await host.fetch("/notes")).json() as Promise<ReadonlyArray<Note>>

function Home({ search }: ComponentPageProps) {
  // Breaks on purpose, for the host's failure panel.
  if (search.get("explode") === "1") throw new Error("The probe exploded on purpose")
  const host = useHost()
  const queryClient = useQueryClient()
  const notes = useQuery({ queryKey: ["probe", "notes"], queryFn: () => notesOf(host) })
  const [text, setText] = useState(search.get("text") ?? "")
  useEffect(
    () =>
      host.onRealtime("notes", () => {
        void queryClient.invalidateQueries({ queryKey: ["probe", "notes"] })
      }),
    [host, queryClient],
  )
  const add = async () => {
    await host.fetch("/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    })
    setText("")
    await queryClient.invalidateQueries({ queryKey: ["probe", "notes"] })
    host.toast.success("Note added")
  }
  const notify = async () => {
    await host.fetch("/notify", { method: "POST" })
    host.toast.success("Notification sent")
  }
  return (
    <>
      <PageHeader
        title="Probe"
        description={`Locale ${host.locale}, time zone ${host.timezone}, ${host.user.name}`}
        actions={<Button onClick={() => void notify()}>Notify me</Button>}
      />
      <div
        data-testid="probe-styled"
        className="x:flex x:flex-col x:gap-3 x:rounded-lg x:bg-surface x:p-4 probe"
      >
        <label className="x:flex x:items-center x:gap-2">
          <span>New note</span>
          <input
            className="x:rounded-md x:border x:border-control x:px-2"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <Button className="x:self-start" variant="outline" onClick={() => void add()}>
          Add note
        </Button>
        <ul aria-label="Notes" className="x:list-disc x:ps-5">
          {(notes.data ?? []).map((note) => (
            <li key={note.id}>
              <a
                href={host.href(`/notes/${note.id}`)}
                onClick={(event) => {
                  event.preventDefault()
                  host.navigate(`/notes/${note.id}?from=list`)
                }}
              >
                {note.body}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </>
  )
}

// Loaded when opened: the builder puts it in a chunk beside web.js.
const NotePage = lazy(() => import("./note-page.tsx"))

function WorkspaceSettings() {
  return (
    <SettingsCard title="Probe for everyone" description="The probe's workspace settings.">
      <p>Probe workspace settings work.</p>
    </SettingsCard>
  )
}

function UserSettings() {
  const host = useHost()
  return (
    <SettingsCard title="Probe for you" description="The probe's personal settings.">
      <p>Probe settings of {host.user.name}.</p>
    </SettingsCard>
  )
}

function NoteBlock({ source, editable, onChange }: ComponentDocBlockProps) {
  return (
    <div
      data-testid="probe-block"
      className="x:flex x:items-center x:gap-2 x:rounded-md x:border x:p-2"
    >
      <span>Probe block: {source.trim()}</span>
      {editable && (
        <Button size="sm" variant="outline" onClick={() => onChange(`${source.trim()}!\n`)}>
          Shout
        </Button>
      )}
    </div>
  )
}

export default defineWeb({
  pages: { "/": Home, "/notes/:id": NotePage },
  settings: { workspace: WorkspaceSettings, user: UserSettings },
  slashCommands: {
    "insert-note": async () => "```probe.note\nhello from the probe\n```\n",
  },
  docBlocks: { note: NoteBlock },
  badge: { topic: "notes", count: async (host) => (await notesOf(host)).length },
})
