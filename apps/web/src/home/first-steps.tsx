import type { Me } from "@audit/domain/identity/schema"
import { cx, link } from "@audit/kit/recipes.ts"
import { holds } from "@audit/web-core/admin"
import { t } from "@lingui/core/macro"
import { useRouter } from "@tanstack/solid-router"
import FolderPlus from "lucide-solid/icons/folder-plus"
import UserPlus from "lucide-solid/icons/user-plus"
import UserRound from "lucide-solid/icons/user-round"
import { For } from "solid-js"
import { Dynamic } from "solid-js/web"
import { hasScreen } from "../shell/nav.ts"

/**
 * An empty workspace: three steps to start with, each one action. What the person may not do
 * (create a project, invite) is left out of the actions, never shown disabled.
 */
export const FirstSteps = (props: { me: Me }) => {
  const router = useRouter()
  const steps = () =>
    [
      holds(props.me, "projects.create")
        ? {
            icon: FolderPlus,
            title: t`Create a project`,
            text: t`A project holds a board of tasks, and the docs and talk around them.`,
            href: "/projects?new=1",
            action: t`New project`,
          }
        : undefined,
      holds(props.me, "invites.create") && hasScreen(router, "/admin/invites")
        ? {
            icon: UserPlus,
            title: t`Invite your team`,
            text: t`Work goes faster with the people it is for. Invite them by email.`,
            href: "/admin/invites",
            action: t`Invite people`,
          }
        : undefined,
      {
        icon: UserRound,
        title: t`Make your profile yours`,
        text: t`Your name, picture, language and time zone, as others see them.`,
        href: "/settings/profile",
        action: t`Open your profile`,
      },
    ].filter((step) => step !== undefined)
  return (
    <section aria-label={t`First steps`} class="flex flex-col gap-3">
      <h2 class="text-base font-medium text-fg-subtle">{t`First steps`}</h2>
      <ol class="flex flex-col">
        <For each={steps()}>
          {(step, index) => (
            <li class="flex items-start gap-4 border-b border-hairline py-4 last:border-b-0">
              <span
                aria-hidden="true"
                class="flex size-7 shrink-0 items-center justify-center rounded-full bg-tint text-sm font-medium text-fg tabular-nums"
              >
                {index() + 1}
              </span>
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <h3 class="text-base font-medium text-fg-strong">{step.title}</h3>
                <p class="text-base text-fg-subtle">{step.text}</p>
              </div>
              <a
                href={step.href}
                class={cx(link, "inline-flex shrink-0 items-center gap-1.5 py-1 text-base")}
              >
                <Dynamic component={step.icon} size={16} aria-hidden="true" />
                {step.action}
              </a>
            </li>
          )}
        </For>
      </ol>
    </section>
  )
}
