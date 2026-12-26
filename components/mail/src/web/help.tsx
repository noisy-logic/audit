/** The keyboard shortcuts and search operators, opened with `?`. */
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@audit/ui/dialog.tsx"
import { Kbd } from "@audit/ui/kbd.tsx"
import { type TextKey, useT } from "./i18n.ts"

export const SHORTCUTS: ReadonlyArray<readonly [string, TextKey]> = [
  ["j", "keyNext"],
  ["k", "keyPrevious"],
  ["o", "keyOpen"],
  ["e", "archive"],
  ["#", "delete"],
  ["r", "reply"],
  ["a", "replyAll"],
  ["f", "forward"],
  ["c", "compose"],
  ["s", "keyStar"],
  ["u", "keyUnread"],
  ["x", "keySelect"],
  ["/", "keySearch"],
  ["?", "keyHelp"],
  ["Esc", "keyClose"],
]

export const OPERATORS: ReadonlyArray<readonly [string, TextKey]> = [
  ["from:ana", "opFrom"],
  ["to:ana", "opTo"],
  ["subject:invoice", "opSubject"],
  ["has:attachment", "opAttachment"],
  ["is:unread", "opUnread"],
  ["is:starred", "opStarred"],
  ["in:sent", "opIn"],
  ["after:2026-01-31", "opAfter"],
  ["before:2026-12-01", "opBefore"],
  ['"exact words"', "opPhrase"],
]

export function HelpDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}) {
  const { t } = useT()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{t("shortcuts")}</DialogTitle>
          <DialogDescription>{t("shortcutsWhere")}</DialogDescription>
        </DialogHeader>
        <dl className="x:m-0 x:grid x:grid-cols-[auto_1fr] x:items-center x:gap-x-4 x:gap-y-1.5 x:text-sm">
          {SHORTCUTS.map(([key, label]) => (
            <div key={key} className="x:contents">
              <dt>
                <Kbd>{key}</Kbd>
              </dt>
              <dd className="x:m-0">{t(label)}</dd>
            </div>
          ))}
        </dl>
        <h3 className="x:m-0 x:text-sm x:font-semibold">{t("searchOperators")}</h3>
        <dl className="x:m-0 x:grid x:grid-cols-[auto_1fr] x:items-center x:gap-x-4 x:gap-y-1.5 x:text-sm">
          {OPERATORS.map(([example, label]) => (
            <div key={example} className="x:contents">
              <dt>
                <code className="x:rounded x:bg-recessed x:px-1 x:py-0.5 x:text-xs">{example}</code>
              </dt>
              <dd className="x:m-0">{t(label)}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  )
}
