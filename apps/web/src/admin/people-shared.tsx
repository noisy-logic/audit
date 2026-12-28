import type { Member } from "@audit/domain/identity/schema"
import { Button } from "@audit/kit/button"
import { Field, Input } from "@audit/kit/field"
import { copyText } from "@audit/web-core/actions/run"
import { t } from "@lingui/core/macro"
import Copy from "lucide-solid/icons/copy"

export const roleName = (role: Member["role"]) =>
  role === "owner"
    ? t`Owner`
    : role === "admin"
      ? t`Admin`
      : role === "member"
        ? t`Member`
        : t`Guest`

/** `focus`: takes focus as it appears, the link just made being what comes next. */
export const LinkField = (props: { url: string; label: string; focus?: boolean }) => (
  <Field label={props.label}>
    <Input
      ref={(element: HTMLInputElement) => {
        if (props.focus === true) queueMicrotask(() => element.focus())
      }}
      readOnly
      value={props.url}
      onFocus={(event) => event.currentTarget.select()}
      end={
        <Button
          size="sm"
          variant="ghost"
          icon={Copy}
          onClick={() => copyText(props.url, t`Link copied`)}
        >
          {t`Copy`}
        </Button>
      }
    />
  </Field>
)
