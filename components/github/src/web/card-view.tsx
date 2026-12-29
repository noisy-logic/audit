/**
 * How a GitHub address shows, from what the host resolved for the reader: an issue, a pull
 * request or a repository as a card (or one compact row inside short texts), anything else of
 * GitHub's as a plain card, and a neutral line for an address the reader may not see, the same
 * whether it exists or not, offering to connect an account when that could help. Every form keeps
 * one height while it waits, so nothing under it moves twice.
 */
import type { LinkCardData, LinkView } from "@audit/component-sdk/web"
import { Avatar } from "@audit/kit/avatar"
import { Button } from "@audit/kit/button"
import BookOpen from "lucide-solid/icons/book-open"
import CircleCheck from "lucide-solid/icons/circle-check"
import CircleDot from "lucide-solid/icons/circle-dot"
import CircleSlash from "lucide-solid/icons/circle-slash"
import GitBranch from "lucide-solid/icons/git-branch"
import GitCommit from "lucide-solid/icons/git-commit-horizontal"
import GitMerge from "lucide-solid/icons/git-merge"
import GitPullRequest from "lucide-solid/icons/git-pull-request"
import GitPullRequestClosed from "lucide-solid/icons/git-pull-request-closed"
import GitPullRequestDraft from "lucide-solid/icons/git-pull-request-draft"
import Plus from "lucide-solid/icons/plus"
import Star from "lucide-solid/icons/star"
import { createMemo, For, type JSX, Match, Show, Switch } from "solid-js"
import { Dynamic } from "solid-js/web"
import { agoText, useGitHub } from "./app.tsx"
import type { TextKey } from "./i18n.ts"

type Kind = "issue" | "pull" | "repo" | "other"

/** The kind of a card by its icon: the kind's name is in the reader's language. */
const KIND_BY_ICON: Readonly<Record<string, Kind>> = {
  "circle-dot": "issue",
  "git-pull-request": "pull",
  "book-marked": "repo",
}

/** Labels shown before "+N": a card stays a few lines with 30 of them. */
const LABELS_SHOWN = 6

/** Field values the server writes as GitHub's own words, each read as the reader's and a tone. */
const FACTS: Readonly<Record<string, { readonly text: TextKey; readonly tone: string }>> = {
  Passing: { text: "Passing", tone: "success" },
  Failing: { text: "Failing", tone: "danger" },
  Pending: { text: "Pending", tone: "warning" },
  Approved: { text: "Approved", tone: "success" },
  "Changes requested": { text: "Changes requested", tone: "danger" },
  "Review required": { text: "Review required", tone: "warning" },
}

/** `owner/repo #12` → its parts; a repository's card has no number. */
const refOf = (card: LinkCardData) => {
  const match = /^(\S+) #(\d+)$/.exec(card.subtitle ?? "")
  return match === null ? null : { repo: match[1]!, number: match[2]! }
}

/** The state's glyph: GitHub's own shapes, so a reader of GitHub knows them at a glance. */
const stateIcon = (kind: Kind, card: LinkCardData) => {
  const tone = card.status?.tone
  if (kind === "issue")
    return tone === "open" ? CircleDot : tone === "done" ? CircleCheck : CircleSlash
  if (kind === "pull")
    return tone === "done"
      ? GitMerge
      : tone === "closed"
        ? GitPullRequestClosed
        : tone === "draft"
          ? GitPullRequestDraft
          : GitPullRequest
  if (kind === "repo") return BookOpen
  return card.icon === "git-commit-horizontal" ? GitCommit : GitBranch
}

/** A label's dot in its GitHub colour; the name stays in the text colour, readable on any. */
const Label = (props: { readonly name: string; readonly color?: string | undefined }) => (
  <li class="gh-label">
    <span class="gh-label-dot" style={{ "background-color": props.color ?? "var(--fg-subtle)" }} />
    <span class="gh-label-name" dir="auto">
      {props.name}
    </span>
  </li>
)

export interface CardViewProps {
  readonly url: string
  readonly view: LinkView
  readonly variant: "card" | "inline"
  /** Shown at the card's end (an issue's "Create task"); never in the inline form. */
  readonly actions?: (card: LinkCardData) => JSX.Element
}

/** The neutral line: it names GitHub and nothing of the thing. */
const Neutral = (props: { readonly children: JSX.Element; readonly inline: boolean }) => (
  <p class="gh-neutral" classList={{ "gh-neutral-card": !props.inline }}>
    <GitBranch size={14} aria-hidden="true" class="gh-muted-icon" />
    {props.children}
  </p>
)

export const CardView = (props: CardViewProps) => {
  const { t } = useGitHub()
  return (
    <Switch>
      <Match when={props.view.state === "visible" && props.view}>
        {(visible) => (
          <Visible
            card={visible().card}
            variant={props.variant}
            {...(props.actions === undefined ? {} : { actions: props.actions })}
          />
        )}
      </Match>
      <Match when={props.view.state === "connect" && props.view}>
        {(connect) => (
          <Neutral inline={props.variant === "inline"}>
            <span class="gh-neutral-text">{t("github")}</span>
            {/* The host gives the app's own address of the component's page. */}
            <a class="gh-link" href={connect().path}>
              {t("connectToSee")}
            </a>
          </Neutral>
        )}
      </Match>
      <Match when={true}>
        <Neutral inline={props.variant === "inline"}>
          <span class="gh-neutral-text">{t("linkOnGitHub")}</span>
        </Neutral>
      </Match>
    </Switch>
  )
}

const Visible = (props: {
  readonly card: LinkCardData
  readonly variant: "card" | "inline"
  readonly actions?: (card: LinkCardData) => JSX.Element
}) => {
  const { context, t } = useGitHub()
  const kind = createMemo(() => KIND_BY_ICON[props.card.icon ?? ""] ?? "other")
  const ref = createMemo(() => refOf(props.card))
  const tone = () => props.card.status?.tone ?? "neutral"
  const icon = () => stateIcon(kind(), props.card)
  const assignees = () => (props.card.people ?? []).filter((person) => person.role === "assignee")
  const labels = () => props.card.labels ?? []
  const facts = () =>
    (props.card.fields ?? []).filter(
      (field) => kind() !== "repo" || FACTS[field.value] !== undefined,
    )
  const title = () => (
    <a
      class="gh-title"
      href={props.card.url}
      target="_blank"
      rel="noopener noreferrer"
      dir="auto"
      title={props.card.title}
    >
      {props.card.title}
    </a>
  )
  const glyph = () => (
    <span class="gh-state" data-tone={tone()} data-kind={kind()}>
      <Dynamic component={icon()} size={16} aria-hidden="true" />
    </span>
  )
  const status = () => (
    <Show when={props.card.status}>
      {(state) => (
        <span class="gh-badge" data-tone={state().tone} data-kind={kind()}>
          {state().label}
        </span>
      )}
    </Show>
  )
  return (
    <Show
      when={props.variant === "card"}
      fallback={
        <div class="gh-inline" data-kind={kind()}>
          {glyph()}
          {title()}
          <Show when={ref()}>
            {(found) => (
              <span class="gh-ref">
                {found().repo}#{found().number}
              </span>
            )}
          </Show>
          {status()}
        </div>
      }
    >
      <article class="gh-card" data-kind={kind()}>
        <div class="gh-head">
          {glyph()}
          <div class="gh-main">
            {title()}
            <p class="gh-meta">
              <Show
                when={ref()}
                fallback={
                  <Show when={props.card.subtitle}>
                    {(subtitle) => (
                      <span class="gh-subtitle" dir="auto">
                        {subtitle()}
                      </span>
                    )}
                  </Show>
                }
              >
                {(found) => (
                  <span class="gh-ref">
                    {found().repo} <span class="gh-number">#{found().number}</span>
                  </span>
                )}
              </Show>
              {status()}
              <Show when={props.card.updatedAt}>
                {(at) => (
                  <span class="gh-when">{t("updated", { when: agoText(context, at()) })}</span>
                )}
              </Show>
            </p>
          </div>
          <Show when={assignees().length > 0}>
            <ul class="gh-people" aria-label={t("assignees")}>
              <For each={assignees().slice(0, 3)}>
                {(person) => (
                  <li title={person.name}>
                    <Avatar
                      name={person.name}
                      size="xs"
                      grouped
                      {...(person.avatarUrl === undefined ? {} : { src: person.avatarUrl })}
                    />
                  </li>
                )}
              </For>
              <Show when={assignees().length > 3}>
                <li class="gh-more">+{assignees().length - 3}</li>
              </Show>
            </ul>
          </Show>
          <Show when={props.actions !== undefined && (kind() === "issue" || kind() === "pull")}>
            <div class="gh-actions">{props.actions?.(props.card)}</div>
          </Show>
        </div>
        <Show when={labels().length > 0}>
          <ul class="gh-labels">
            <For each={labels().slice(0, LABELS_SHOWN)}>
              {(label) => <Label name={label.name} color={label.color} />}
            </For>
            <Show when={labels().length > LABELS_SHOWN}>
              <li
                class="gh-more"
                title={labels()
                  .slice(LABELS_SHOWN)
                  .map((label) => label.name)
                  .join(", ")}
              >
                {t("moreLabels", { count: labels().length - LABELS_SHOWN })}
              </li>
            </Show>
          </ul>
        </Show>
        <Show when={facts().length > 0 || kind() === "repo"}>
          <ul class="gh-facts">
            <Show when={kind() === "repo"}>
              <RepoFacts card={props.card} />
            </Show>
            <For each={facts()}>
              {(field) => {
                const fact = FACTS[field.value]
                return (
                  <li class="gh-fact" data-tone={fact?.tone}>
                    <Show
                      when={fact}
                      fallback={
                        <>
                          <span class="gh-fact-label">{field.label}</span>
                          <span dir="auto">{field.value}</span>
                        </>
                      }
                    >
                      {(known) => t(known().text)}
                    </Show>
                  </li>
                )
              }}
            </For>
          </ul>
        </Show>
      </article>
    </Show>
  )
}

/** A repository's language, stars and whether it is private: its fields, read by their order. */
const RepoFacts = (props: { readonly card: LinkCardData }) => {
  const { t } = useGitHub()
  // The server sends stars first, then the language when there is one.
  const stars = () => props.card.fields?.[0]?.value
  const language = () => props.card.fields?.[1]?.value
  return (
    <>
      <Show when={language()}>
        {(name) => (
          <li class="gh-fact">
            <span class="gh-lang-dot" aria-hidden="true" />
            {name()}
          </li>
        )}
      </Show>
      <Show when={stars()}>
        {(count) => (
          <li class="gh-fact">
            <Star size={14} aria-hidden="true" class="gh-muted-icon" />
            {t("stars", { count: count() })}
          </li>
        )}
      </Show>
    </>
  )
}

/** "Create task" on an issue's or pull request's card. */
export const CreateTaskButton = (props: { readonly onClick: () => void }) => {
  const { t } = useGitHub()
  return (
    <Button size="sm" variant="ghost" icon={Plus} onClick={() => props.onClick()}>
      {t("createTask")}
    </Button>
  )
}
