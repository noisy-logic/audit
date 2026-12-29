/**
 * A task made from an issue's or pull request's card: its title (the card's, which the person may
 * change, since everyone who sees the project will read it) and the project; the task tracks the
 * item. Loaded the first time someone asks for it.
 */
import type { LinkCardData } from "@audit/component-sdk/web"
import { Button } from "@audit/kit/button"
import { Dialog } from "@audit/kit/dialog"
import { Field, Input } from "@audit/kit/field"
import { Select } from "@audit/kit/select"
import { Scoped } from "@audit/component-sdk/web/solid"
import { createSignal, Show } from "solid-js"
import { createQuery, keys, messageOf, useGitHub } from "./app.tsx"

interface Project {
  readonly id: string
  readonly name: string
  readonly slug: string
}

interface Created {
  readonly number: number
  readonly projectSlug: string
  readonly notTracked: string | null
}

export const CreateTaskDialog = (props: {
  readonly card: LinkCardData
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}) => {
  const { context, t } = useGitHub()
  const projects = createQuery(context, () => ({
    queryKey: keys.projects,
    queryFn: () => context.api.json<ReadonlyArray<Project>>("GET", "/projects"),
    enabled: props.open,
    staleTime: 60_000,
  }))
  const [title, setTitle] = createSignal(props.card.title)
  const [project, setProject] = createSignal<string | undefined>()
  const [error, setError] = createSignal<string | null>(null)
  const [busy, setBusy] = createSignal(false)
  const chosen = () => project() ?? projects().data?.[0]?.id
  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    const projectId = chosen()
    if (projectId === undefined || title().trim() === "") return
    setBusy(true)
    setError(null)
    try {
      const created = await context.api.json<Created>("POST", "/tasks", {
        projectId,
        title: title().trim(),
        url: props.card.url,
      })
      const path = `/p/${created.projectSlug}/t/${created.number}`
      context.toast({
        title:
          created.notTracked === null
            ? t("taskCreated")
            : t("taskCreatedNotTracked", { reason: created.notTracked }),
        tone: created.notTracked === null ? "success" : "error",
        action: { label: t("openTask"), onClick: () => context.open(path) },
      })
      props.onOpenChange(false)
    } catch (failure) {
      setError(messageOf(failure, t))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t("createTaskTitle")}
      size="sm"
    >
      <Scoped>
        <form class="gh-form" onSubmit={(event) => void submit(event)}>
          <Field label={t("title")} help={t("titleShared")}>
            <Input
              value={title()}
              dir="auto"
              maxLength={500}
              required
              onInput={(event) => setTitle(event.currentTarget.value)}
            />
          </Field>
          <Show
            when={(projects().data?.length ?? 1) > 0}
            fallback={<p class="gh-help">{t("noProjects")}</p>}
          >
            <Select
              label={t("project")}
              value={chosen()}
              options={(projects().data ?? []).map((entry) => ({
                value: entry.id,
                label: entry.name,
              }))}
              onChange={setProject}
            />
          </Show>
          <Show when={error()}>
            {(message) => (
              <p class="gh-error" role="alert">
                {message()}
              </p>
            )}
          </Show>
          <div class="gh-form-actions">
            <Button type="button" variant="ghost" onClick={() => props.onOpenChange(false)}>
              {t("cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={busy()}
              disabled={chosen() === undefined}
            >
              {t("create")}
            </Button>
          </div>
        </form>
      </Scoped>
    </Dialog>
  )
}
