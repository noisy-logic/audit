import { useRef, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Trans, useLingui } from "@lingui/react/macro"
import type { ImportIssue } from "@audit/domain/docs/schema"
import type { DocId, EntityId } from "@audit/domain/ids"
import { TEMPLATES } from "@audit/editor/templates"
import { Button } from "@audit/ui/button.tsx"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@audit/ui/dialog.tsx"
import { FileButton } from "@audit/ui/file-button.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Radio, RadioGroup } from "@audit/ui/radio-group.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "@audit/ui/tooltip.tsx"
import { SquarePen } from "lucide-react"
import { callApi } from "@audit/web-core/api"
import { ErrorMessage } from "../feedback.tsx"
import { ImportIssueList } from "./import-issues.tsx"
import { requestPaneCommand } from "@audit/web-core/docs/pane-commands"

interface NewDocDialogProps {
  readonly parentId: EntityId
  readonly hrefFor: (docId: DocId) => string
  /** Changes for each request from elsewhere (for example the command palette); each opens once. */
  readonly requestId?: string | undefined
}

/** Creates a blank or template doc, or imports a Markdown file as a new doc. */
export const NewDocDialog = ({ parentId, hrefFor, requestId }: NewDocDialogProps) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState("")
  const [template, setTemplate] = useState("blank")
  const [error, setError] = useState<unknown>(null)
  const [handledRequest, setHandledRequest] = useState<string | undefined>(undefined)
  // A Markdown import whose front matter was not all carried over: listed before opening the doc.
  const [imported, setImported] = useState<{
    readonly docId: DocId
    readonly issues: ReadonlyArray<ImportIssue>
  } | null>(null)
  if (requestId !== undefined && requestId !== handledRequest) {
    setHandledRequest(requestId)
    setOpen(true)
  }

  const templateLabels: Record<string, string> = {
    "meeting-notes": t`Meeting notes`,
    rfc: t`RFC`,
    "decision-record": t`Decision record`,
    runbook: t`Runbook`,
    "project-brief": t`Project brief`,
  }

  // Set once a doc is made: the dialog then leaves focus to the new doc, not to its trigger.
  const created = useRef(false)
  const finish = async (docId: DocId, search: string | undefined) => {
    await queryClient.invalidateQueries({ queryKey: ["docs"] })
    created.current = true
    setOpen(false)
    setImported(null)
    const href = search
      ? `${hrefFor(docId)}?template=${encodeURIComponent(search)}`
      : hrefFor(docId)
    await navigate({ href })
    // As from the tree: the new note takes focus, so typed letters land in it, not in shortcuts.
    requestPaneCommand(docId, "focus")
  }

  const create = useMutation({
    mutationFn: () =>
      callApi((api) =>
        api.docs.create({ payload: { parentId, title: title.trim() || t`Untitled` } }),
      ),
    onSuccess: (doc) => {
      setError(null)
      void finish(doc.id, template === "blank" ? undefined : template)
    },
    onError: setError,
  })

  const importMarkdown = useMutation({
    mutationFn: async (file: File) => {
      const markdown = await file.text()
      const name = file.name.replace(/\.(md|markdown)$/i, "")
      return callApi((api) =>
        api.docs.import({
          payload: { parentId, markdown, ...(name === "" ? {} : { title: name }) },
        }),
      )
    },
    onSuccess: (doc) => {
      setError(null)
      if (doc.issues.length === 0) {
        void finish(doc.id, undefined)
        return
      }
      void queryClient.invalidateQueries({ queryKey: ["docs"] })
      setImported({ docId: doc.id, issues: doc.issues })
    },
    onError: setError,
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) created.current = false
        setOpen(next)
        if (!next) setImported(null)
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <DialogTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t`New document`}
                  className="text-fg-muted"
                />
              }
            />
          }
        >
          <SquarePen aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent>{t`New document`}</TooltipContent>
      </Tooltip>
      <DialogContent finalFocus={() => !created.current}>
        <DialogHeader>
          <DialogTitle>
            <Trans>New document</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>Start from a blank page or a template, or import a Markdown file.</Trans>
          </DialogDescription>
        </DialogHeader>
        {error !== null && <ErrorMessage error={error} />}
        {imported !== null ? (
          <div className="space-y-3">
            <p className="text-sm">
              <Trans>The doc was imported, but some of its front matter could not be kept:</Trans>
            </p>
            <ImportIssueList issues={imported.issues} />
            <div className="flex justify-end">
              <Button type="button" onClick={() => void finish(imported.docId, undefined)}>
                <Trans>Open doc</Trans>
              </Button>
            </div>
          </div>
        ) : (
          <>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault()
                create.mutate()
              }}
            >
              <div className="space-y-2">
                <Label htmlFor="new-doc-title">
                  <Trans>Title</Trans>
                </Label>
                <Input
                  id="new-doc-title"
                  value={title}
                  maxLength={200}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <span id="new-doc-template" className="block text-sm font-medium">
                  <Trans>Template</Trans>
                </span>
                <RadioGroup
                  aria-labelledby="new-doc-template"
                  value={template}
                  onValueChange={setTemplate}
                >
                  {["blank", ...TEMPLATES.map((item) => item.id)].map((id) => (
                    <Radio key={id} value={id}>
                      {id === "blank" ? t`Blank` : templateLabels[id]}
                    </Radio>
                  ))}
                </RadioGroup>
              </div>
              <div className="flex justify-end">
                <Button type="submit" disabled={create.isPending}>
                  <Trans>Create</Trans>
                </Button>
              </div>
            </form>
            <div className="border-t pt-4">
              <FileButton
                inputId="import-markdown"
                accept=".md,.markdown,text/markdown"
                disabled={importMarkdown.isPending}
                onFiles={([file]) => {
                  if (file !== undefined) importMarkdown.mutate(file)
                }}
              >
                <Trans>Import Markdown file…</Trans>
              </FileButton>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
