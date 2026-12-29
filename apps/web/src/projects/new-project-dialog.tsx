import type { ProjectSummary } from "@audit/domain/projects/schema"
import { slugify } from "@audit/domain/projects/slug"
import { Button } from "@audit/kit/button"
import { RadioGroup } from "@audit/kit/choice"
import { Dialog } from "@audit/kit/dialog"
import { Field, FieldError, Input } from "@audit/kit/field"
import { callApi } from "@audit/web-core/api"
import { errorKind, validationField } from "@audit/web-core/errors"
import { FIELD_LIMITS } from "@audit/web-core/forms"
import { keys } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQueryClient } from "@tanstack/solid-query"
import { createSignal, createUniqueId, Show } from "solid-js"
import { isolated } from "../tasks/task-ref.tsx"

/** "New project": a name, the address it gives (shown while typing), and who can see it. */
export const NewProjectDialog = (props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (project: ProjectSummary) => void
}) => {
  const queryClient = useQueryClient()
  const formId = createUniqueId()
  const [name, setName] = createSignal("")
  const [visibility, setVisibility] = createSignal<"workspace" | "restricted">("workspace")
  const [pending, setPending] = createSignal(false)
  const [errors, setErrors] = createSignal<{ name?: string; form?: string }>({})
  // The server makes the same slug, or the next free one when another project has it.
  const slug = () => slugify(name().trim())

  const reset = () => {
    setName("")
    setVisibility("workspace")
    setErrors({})
  }

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    setPending(true)
    setErrors({})
    try {
      const project = await callApi((api) =>
        api.projects.create({ payload: { name: name().trim(), visibility: visibility() } }),
      )
      await queryClient.invalidateQueries({ queryKey: keys.projects })
      props.onOpenChange(false)
      reset()
      props.onCreated(project)
    } catch (error) {
      setErrors(
        validationField(error) === "name"
          ? { name: t`Give the project a name of up to 120 characters.` }
          : errorKind(error) === "forbidden"
            ? { form: t`You cannot create projects in this workspace.` }
            : { form: t`Could not create the project. Try again.` },
      )
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) reset()
        props.onOpenChange(open)
      }}
      title={t`New project`}
      description={t`A project holds a board of tasks and the people working on them.`}
      size="md"
      footer={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t`Cancel`}</Button>
          <Button type="submit" form={formId} variant="primary" loading={pending()}>
            {t`Create project`}
          </Button>
        </>
      }
    >
      <form id={formId} class="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Field
          label={t`Name`}
          help={t`Its address: /p/${isolated(slug())}. Tasks are named ${isolated(slug())}#12; a number is added when another project has it.`}
          error={errors().name}
        >
          <Input
            value={name()}
            maxLength={FIELD_LIMITS.projectName}
            required
            autocomplete="off"
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </Field>
        <RadioGroup
          label={t`Who can see it`}
          value={visibility()}
          onChange={(value) => setVisibility(value as "workspace" | "restricted")}
          options={[
            {
              value: "workspace",
              label: t`Everyone in the workspace`,
            },
            {
              value: "restricted",
              label: t`Only people added to it`,
              description: t`Admins see it exists, not what is inside.`,
            },
          ]}
        />
        <Show when={errors().form}>
          <FieldError>{errors().form}</FieldError>
        </Show>
      </form>
    </Dialog>
  )
}
