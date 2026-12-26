/**
 * The owner confirms a component change with their password again, or with a code from their
 * authenticator app when their account has no password. What the change is, and the trust it
 * needs, is shown above the fields by the caller.
 */
import { Trans, useLingui } from "@lingui/react/macro"
import { Button } from "@audit/ui/button.tsx"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import { useId, useState, type FormEvent, type ReactNode } from "react"
import { TextField } from "../../form.tsx"
import { problemOf } from "./problems.ts"

export interface OwnerProof {
  readonly password?: string
  readonly totpCode?: string
}

export function ConfirmOwnerDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel,
  pending,
  error,
  onConfirm,
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title: string
  readonly description: ReactNode
  readonly children?: ReactNode
  readonly confirmLabel: string
  readonly pending: boolean
  readonly error: unknown
  readonly onConfirm: (proof: OwnerProof) => void
}) {
  const { t } = useLingui()
  const [withCode, setWithCode] = useState(false)
  const [secret, setSecret] = useState("")
  // The error of the last try, until the reader switches between password and code.
  const [dismissed, setDismissed] = useState<unknown>(null)
  const problem =
    error === null || error === undefined || error === dismissed ? null : problemOf(error)
  // What the change is and the trust it needs: read with the field, which takes focus first.
  const aboutId = useId()
  const about = children === undefined ? undefined : aboutId

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onConfirm(withCode ? { totpCode: secret.trim() } : { password: secret })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setSecret("")
        onOpenChange(next)
      }}
    >
      <DialogContent size="md">
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {children === undefined ? null : <div id={aboutId}>{children}</div>}
          {withCode ? (
            <TextField
              key="code"
              name="component-confirm-code"
              label={t`Code from your authenticator app`}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              width="xs"
              aria-describedby={about}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              error={problem?.field === "secret" ? problem.message : undefined}
            />
          ) : (
            <TextField
              key="password"
              name="component-confirm-password"
              type="password"
              label={t`Your password`}
              autoComplete="current-password"
              required
              width="md"
              aria-describedby={about}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              error={problem?.field === "secret" ? problem.message : undefined}
            />
          )}
          <Button
            type="button"
            variant="link"
            className="h-auto justify-self-start px-0 text-start whitespace-normal"
            onClick={() => {
              setWithCode(!withCode)
              setSecret("")
              setDismissed(error)
            }}
          >
            {withCode ? (
              <Trans>Confirm with your password instead</Trans>
            ) : (
              <Trans>No password on this account? Use an authenticator code</Trans>
            )}
          </Button>
          {problem !== null && problem.field !== "secret" && (
            <p role="alert" className="text-sm text-danger">
              {problem.message}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={pending || secret === ""}>
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
