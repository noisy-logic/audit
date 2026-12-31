import type { Notification } from "@audit/domain/notifications/schema"
import { subjectParts } from "@audit/web-core/inbox"
import { Show } from "solid-js"
import { kindLabel } from "./kind.ts"

/**
 * What a notification is about: a task's ref and its title, each isolated so a right-to-left
 * title keeps the ref out of its direction; its kind when it names nothing. The server lists only
 * what the person may still read, and names a task's project only for someone who may see it.
 * With `quietRef`, a ref beside a title is only read out, not shown: the title says it, and the
 * row has little room. With `noRef` it is left out: the caller says where the item is itself.
 */
export const NotificationSubject = (props: {
  notification: Notification
  quietRef?: boolean
  noRef?: boolean
}) => {
  const parts = () => subjectParts(props.notification)
  return (
    <Show
      when={parts().ref !== null || parts().title !== null}
      fallback={<bdi>{kindLabel(props.notification)}</bdi>}
    >
      <Show when={!(props.noRef && parts().title !== null) && parts().ref}>
        {(ref) => (
          <bdi class={props.quietRef && parts().title !== null ? "sr-only" : undefined}>
            {ref()}{" "}
          </bdi>
        )}
      </Show>
      <Show when={parts().title}>{(title) => <bdi>{title()}</bdi>}</Show>
    </Show>
  )
}
