/**
 * The browser half of a component. The package's web bundle (`src/web.ts` or `src/web.tsx`,
 * built into `manifest.web`) default-exports `defineWeb({ … })`. The app loads that entry once the
 * component is enabled for the person; what it renders sits behind `lazy(() => import(…))`, so
 * a page's code downloads only when the page opens.
 *
 * A place in the interface is a slot: `mount(element, props, context)` draws into `element` with
 * any framework (or none) and returns `{ update, unmount }`. The host calls `update` when the same
 * place shows other props (another note, a changed block) and `unmount` when it goes. Solid
 * components get the host's own Solid, kit, query client and router through `solid(Component)`
 * from `@audit/component-sdk/web/solid`.
 *
 * Everything else a component adds (navigation and its badge, palette commands, shortcuts, entity
 * menu entries, slash commands, where its notifications open) is data the host renders. The
 * manifest declares each place; the host refuses a web module that implements something else.
 */
import type { QueryClient } from "@tanstack/query-core"

/** A value read with `get` and watched with `subscribe`, the shape of every live value here. */
export interface Readable<T> {
  readonly get: () => T
  /** Runs `listener` after every change; returns the unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void
}

/** The icons a task mark may show; the app draws them, so a mark costs the board no download. */
export const TASK_MARK_ICONS = [
  "circle-dot",
  "circle-check",
  "circle-x",
  "git-pull-request",
  "git-pull-request-draft",
  "git-pull-request-closed",
  "git-merge",
  "pause",
  "triangle-alert",
  "clock",
  "link",
] as const
export type TaskMarkIcon = (typeof TASK_MARK_ICONS)[number]

/**
 * A small sign on a task's card (the board, My tasks) and row (the task list): an icon in the
 * card's quiet colour, tinted by `tone`, with `label` read out and shown on hover. The icon alone
 * must tell states apart: the tint is never the only difference.
 */
export interface TaskMark {
  readonly icon: TaskMarkIcon
  /** What it says, in the reader's language: `Pull request merged`. At most 120 characters. */
  readonly label: string
  /** `neutral` without one. */
  readonly tone?: "neutral" | "info" | "success" | "warning" | "danger"
}

/**
 * The marks of the tasks in `taskIds`, at most 100 of them: those whose cards are in view, or
 * about to be. Followed while the cards are; a task without a mark is left out of the map. Patch
 * it as things change (on `onRealtime`); the app redraws only the cards whose marks changed.
 */
export type TaskMarks = (
  context: WebContext,
  taskIds: ReadonlyArray<string>,
) => Readable<ReadonlyMap<string, TaskMark>>

/** What a mounted slot gives back to the host. */
export interface Mounted<P> {
  /** The same place shows other props; without it the host mounts again. */
  readonly update?: (props: P) => void
  /** Removes everything it drew and stops everything it started. */
  readonly unmount: () => void
}

/** Draws a place into `element`. It may throw: the host shows a failure with Retry instead. */
export type Slot<P> = (element: HTMLElement, props: P, context: WebContext) => Mounted<P>

const LAZY = Symbol.for("audit.component.lazy")

/** A slot whose code loads the first time the host shows it. */
export interface LazySlot<P> {
  readonly [LAZY]: () => Promise<Slot<P> | { readonly default: Slot<P> }>
}

export type SlotSource<P> = Slot<P> | LazySlot<P>

/** A slot loaded on demand: `lazy(() => import("./page.ts"))`, a chunk beside `web.js`. */
export const lazy = <P>(
  load: () => Promise<Slot<P> | { readonly default: Slot<P> }>,
): LazySlot<P> => ({ [LAZY]: load })

/** The slot itself, loading it first when it is lazy. */
export const resolveSlot = async <P>(source: SlotSource<P>): Promise<Slot<P>> => {
  if (typeof source === "function") return source
  const loaded = await source[LAZY]()
  const slot = typeof loaded === "function" ? loaded : loaded.default
  if (typeof slot !== "function") throw new Error("Its lazy slot does not export a mount function")
  return slot
}

export interface WebUser {
  readonly id: string
  readonly name: string
  readonly role: "owner" | "admin" | "member" | "guest"
}

/** Thrown by `api` for an answer outside 2xx: the status and the server's message. */
export class ComponentApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: unknown,
  ) {
    super(message)
    this.name = "ComponentApiError"
  }

  /** Every component bundles its own copy of this class: `instanceof` knows the app's too. */
  static override [Symbol.hasInstance](value: unknown): boolean {
    return value instanceof Error && value.name === "ComponentApiError"
  }
}

/**
 * The component's own routes, `/api/components/<id><path>`, as the signed-in person. Answers are
 * typed by the caller: the server half's routes return plain `Response`s.
 */
export interface ComponentApi {
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>
  /** JSON in and out; rejects with `ComponentApiError`. `headers` adds a `Reauth-Proof`, say. */
  readonly json: <T>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    headers?: Readonly<Record<string, string>>,
  ) => Promise<T>
  /** The URL of one of its routes, for an `<img>`, a download or a link. */
  readonly url: (path: string) => string
}

export interface ToastOptions {
  readonly title: string
  readonly description?: string
  readonly tone?: "success" | "error"
  readonly action?: { readonly label: string; readonly onClick: () => void }
}

export interface ConfirmOptions {
  readonly title: string
  readonly description: string
  readonly confirmLabel: string
  /** A red button, for something that cannot be undone. */
  readonly danger?: boolean
}

/** What `pickItem` offers: items of these types the person may see. */
export interface PickItemOptions {
  /** Item types: the app's (`task`, `doc`) or a component's own. */
  readonly types: ReadonlyArray<string>
  /** The dialog's title ("Link a task or doc"); "Choose an item" when left out. */
  readonly title?: string
  /** Ids of items already linked: left out, so the picker offers only what adds a link. */
  readonly linked?: ReadonlyArray<string>
}

/** What a component draws over the page (`context.overlay`). */
export interface OverlayProps {
  /** Takes it away: call it once its dialog has closed. */
  readonly close: () => void
}

/** The item the person picked, with what the picker showed of it. */
export interface PickedItem extends ItemReference {
  readonly type: string
  readonly title: string
}

/** Whose daily note `openDailyNote` opens: a project's, or the person's own without one. */
export interface DailyNoteOptions {
  readonly projectId?: string
}

/** What a reference to an item gives: enough to link to it without knowing its kind. */
export interface ItemReference {
  readonly id: string
  readonly type?: string
  readonly href?: string
  readonly restricted: boolean
  readonly deleted: boolean
}

/**
 * Rich text as the app stores it: the editor's JSON (`{ type: "doc", content: [...] }`), the
 * shape of `host.richText` on the server. `null` is no text.
 */
export type RichTextValue = unknown

export interface RichTextEditProps {
  /** The text it starts with; a later `update` with another value replaces what is shown. */
  readonly value: RichTextValue
  /** The accessible name of the text ("Description"). */
  readonly label: string
  readonly placeholder?: string
  /** After every change, with the whole text as it is now. */
  readonly onChange: (value: RichTextValue) => void
  /** The project around the text: `#34` and `#` offer its tasks. */
  readonly project?: { readonly id: string; readonly slug: string } | null
  readonly autofocus?: boolean
}

/**
 * What the reader shows: stored rich text (`value`), or Markdown in the app's dialect
 * (`markdown`): wikilinks, mentions, `#34` and task refs become the app's live links, with its
 * previews and access checks, and a link to something the reader cannot see reads as restricted.
 * Images other than the app's stored files are not shown.
 */
export type RichTextViewProps =
  | { readonly value: RichTextValue; readonly markdown?: undefined }
  | { readonly markdown: string; readonly value?: undefined }

/**
 * The app's own editor and reader of rich text, for a component's fields: links, mentions, `#34`,
 * embeds and Markdown shortcuts as everywhere in the app. Each draws into `element` and returns
 * `{ update, unmount }` like a slot. Their code downloads the first time one is drawn, never
 * with the component's own bundle; until then the place shows a quiet placeholder.
 */
export interface RichTextHost {
  readonly edit: (element: HTMLElement, props: RichTextEditProps) => Mounted<RichTextEditProps>
  readonly view: (element: HTMLElement, props: RichTextViewProps) => Mounted<RichTextViewProps>
}

/** The colour a link card's status takes. */
export type LinkTone = "open" | "progress" | "done" | "closed" | "draft" | "danger" | "neutral"

/**
 * A card its server's link provider resolved, as one reader sees it: the component's own words
 * (`kind`, the status label, field labels) already in the reader's language, texts cut and
 * cleaned, avatars through the server.
 */
export interface LinkCardData {
  readonly kind: string
  readonly title: string
  readonly subtitle?: string
  readonly url: string
  readonly icon?: string
  readonly status?: { readonly label: string; readonly tone: LinkTone }
  readonly people?: ReadonlyArray<{
    readonly name: string
    readonly avatarUrl?: string
    readonly role?: string
  }>
  readonly labels?: ReadonlyArray<{ readonly name: string; readonly color?: string }>
  readonly fields?: ReadonlyArray<{ readonly label: string; readonly value: string }>
  readonly updatedAt?: string
}

/**
 * What one reader may know of an address: its card, nothing (it may not exist, or they may not
 * see it: the two look the same), or that they must first connect an account on `path`, one of
 * the component's pages.
 */
export type LinkView =
  | { readonly state: "visible"; readonly card: LinkCardData }
  | { readonly state: "hidden" }
  | { readonly state: "connect"; readonly label: string; readonly path: string }

/** An address one of its providers recognises: its stored key and what the reader may see. */
export interface LinkPreview {
  readonly url: string
  /** `<component id>:<link id>:<the provider's own key>`. */
  readonly key: string
  readonly view: LinkView
}

/**
 * Its own link providers, as the signed-in person sees them, through the host: the same answers,
 * caches and per-person limits as the app's cards. A provider's keys changing (its server calls
 * `host.links.invalidate`) arrive as `links.changed` with `{ keys }` on `onRealtime`.
 */
export interface ComponentLinks {
  /** What the person may see of up to 20 addresses; addresses of other components are left out. */
  readonly preview: (addresses: ReadonlyArray<string>) => Promise<ReadonlyArray<LinkPreview>>
  /** Its provider `link`'s `search` for `query`; only cards the person may see. */
  readonly search: (
    link: string,
    query: string,
    limit?: number,
  ) => Promise<
    ReadonlyArray<{ readonly url: string; readonly key: string; readonly card: LinkCardData }>
  >
}

/** The realtime topic on which the host says which of its keys to ask for again. */
export const LINKS_CHANGED = "links.changed"

/** Everything the host offers a component's web code; one per component. */
export interface WebContext {
  readonly componentId: string
  /** The person's language (`pt-BR`); `messages` picks from a component's own catalogs. */
  readonly locale: string
  readonly timeZone: string
  /** `null` only on a sign-in screen. */
  readonly user: WebUser | null
  readonly api: ComponentApi
  /** Calls `handler` for each `host.realtime.publish(…, topic, data)` of its server. */
  readonly onRealtime: (topic: string, handler: (data: unknown) => void) => () => void
  /** The app's query cache: keys starting with the component's id are its own. */
  readonly queryClient: QueryClient
  /**
   * Its texts in the person's language: the exact locale, then its language (`pt` for `pt-BR`),
   * then English.
   */
  readonly messages: <K extends string>(
    catalogs: { readonly en: Readonly<Record<K, string>> } & Readonly<
      Record<string, Readonly<Record<K, string>>>
    >,
  ) => (key: K) => string
  /** The theme shown now, followed live. */
  readonly theme: Readable<"light" | "dark">
  /** A design token's value (`color-accent`, `radius-md`), as the app's stylesheet sets it now. */
  readonly token: (name: string) => string
  readonly toast: (options: ToastOptions) => void
  /** The app's confirm dialog; `true` when the person confirmed. */
  readonly confirm: (options: ConfirmOptions) => Promise<boolean>
  /** App URL of one of its pages (`/notes/1` → `/x/<id>/notes/1`). */
  readonly href: (path: string) => string
  /** Opens one of its pages. */
  readonly navigate: (path: string, options?: { readonly replace?: boolean }) => void
  /** Opens any app path (`/p/engineering/t/34`) or an item by reference. */
  readonly open: (target: string | ItemReference) => void
  /** Where an item opens, `undefined` when it has no page or the person may not see it. */
  readonly itemHref: (item: ItemReference) => string | undefined
  /**
   * The app's item picker: a dialog with the quick search over the items of `types` the person
   * may see, recent ones first. The item picked, or `null` when they closed it.
   */
  readonly pickItem: (options: PickItemOptions) => Promise<PickedItem | null>
  /**
   * Draws one of its own slots over the page, where the person is (a dialog a menu entry or a
   * section's button opens), with the app's words and cache, until it calls `close`. Resolves
   * then, and when the slot failed to load.
   */
  readonly overlay: (slot: SlotSource<OverlayProps>) => Promise<void>
  /**
   * Opens the daily note of `date` (`YYYY-MM-DD`): the person's own, or with `projectId` the
   * project's shared one. The first time, the app makes it from the daily template in the "Daily
   * notes" folder. Rejects when the server refuses (the project's daily notes are off, or the
   * person may not write there).
   */
  readonly openDailyNote: (date: string, options?: DailyNoteOptions) => Promise<void>
  /**
   * Runs `request` and, when the server asks the person to confirm it is them, asks, then runs it
   * once more with the `Reauth-Proof` header. Rejects when they cancel.
   */
  readonly withProof: <A>(
    action: string,
    request: (headers: Readonly<Record<string, string>>) => Promise<A>,
  ) => Promise<A>
  /** What its server's `host.http.availability` answered for this person, kept current. */
  readonly availability: Readable<unknown>
  /** Its own panels of the whole app. */
  readonly panels: ComponentPanels
  /** What the person has open now, followed live. */
  readonly openContext: Readable<OpenContext>
  /**
   * The actions the app has for an item of its own on `place` (every component's, its own too),
   * followed live, to draw where it shows the item (a menu of an event): a component offers
   * others' actions without knowing them. Empty while none is offered.
   */
  readonly actionsFor: (place: ActionPlace, on: ActionOn) => Readable<ReadonlyArray<OfferedAction>>
  /** The app's rich text editor and reader, loaded when first drawn. */
  readonly richText: RichTextHost
  /** Its link providers' cards and search, as the person sees them. */
  readonly links: ComponentLinks
}

// The props of each place.

export interface PageProps {
  /** The manifest's page path that matched (`/notes/:id`). */
  readonly page: string
  readonly params: Readonly<Record<string, string>>
  readonly search: URLSearchParams
  /** Sets the page's title (tab and header) while it is shown. */
  readonly setTitle: (title: string) => void
}

export interface SettingsPanelProps {
  readonly scope: "workspace" | "user" | "project"
  /** For `project` panels. */
  readonly projectId: string | null
}

export interface DocBlockProps {
  /** The fenced block's text. */
  readonly source: string
  readonly editable: boolean
  /** Replaces the text; does nothing while the doc is read-only. */
  readonly onChange: (source: string) => void
}

/** An item of one of its own types, drawn inside a doc (`![[…]]`) or a card. */
export interface EmbedProps {
  readonly type: string
  readonly id: string
}

/**
 * A section on the side of a task's or a doc's page, or on home (`id` is then the person's own,
 * `projectId` null).
 */
export interface SectionProps {
  readonly on: "task" | "doc" | "home"
  readonly id: string
  readonly projectId: string | null
}

/**
 * An address it recognises (`contributes.links` with `card`), drawn by the component for every
 * answer: a card, a neutral line when the reader may not see it (the same whether it exists or
 * not), or the offer to connect an account. `inline` is the compact form of short texts (comments,
 * messages); `card` the full one under a description or a doc. A new answer (the thing changed, or
 * what the reader may see did) comes as an update.
 */
export interface LinkCardProps {
  readonly link: string
  readonly url: string
  readonly key: string
  readonly view: LinkView
  readonly variant: "card" | "inline"
}

export interface SignInProps {
  /** Where the person goes once signed in. */
  readonly redirect: string
}

/** A view of the docs workspace's side pane. */
export interface SideViewProps {
  readonly docId: string | null
  readonly projectId: string | null
}

export interface ProjectViewProps {
  readonly projectId: string
  readonly projectSlug: string
  /** The view's address query (`?view=month`), so a link or a reload shows what was shown. */
  readonly search: URLSearchParams
  /** Sets the view's address query; `replace` changes this entry of the history, not a new one. */
  readonly setSearch: (search: URLSearchParams, options?: { readonly replace?: boolean }) => void
}

/** What a notification of one of its kinds carries, to say where it opens. */
export interface NotificationTarget {
  readonly kind: string
  readonly entityId: string
  /** A string field of the payload its server sent. */
  readonly text: (key: string) => string | null
}

/** The item an entity menu is opened on. */
export interface MenuTarget {
  readonly kind: string
  readonly id: string
}

/**
 * Whether a component's places apply to the person: `true` all of them, `false` none (only the
 * workspace's settings stay, for those who configure it, so it can be made to work), `"settings"`
 * none but the person's own settings, for a person who turned it off for themselves and may turn
 * it on again there.
 */
export type Availability = boolean | "settings"

/** Something open on the page, as the app names it. Only what the person may see is ever here. */
export interface OpenItem {
  /**
   * `project`, `task`, `doc`, `channel`, `column`, `thread`, or a component's own type
   * (`calendar:event`).
   */
  readonly kind: string
  readonly id: string
  readonly title: string
  /** What it belongs to, where its id alone does not say: a column's board, a thread's channel. */
  readonly parent?: OpenItem
}

/**
 * A text field the app lets a component write into: a doc, a task's description, a comment or a
 * message being written. Every change is one step of the field's own undo (Mod+Z), and the app
 * offers Undo in a notice after it.
 */
export interface TextField {
  readonly in: "doc" | "task" | "comment" | "message" | "text"
  /** The item whose text it is (the doc, the task), when there is one. */
  readonly item: OpenItem | null
  /** What is selected, as Markdown; empty when nothing is. */
  readonly selection: () => string
  /** The whole text, as Markdown. */
  readonly text: () => string
  /**
   * Puts Markdown at the cursor, after the selection. `false` when the field is gone, read-only or
   * changed so much that the place no longer exists.
   */
  readonly insert: (markdown: string) => boolean
  /** Replaces the selection (the whole text when nothing is selected) with Markdown. */
  readonly replace: (markdown: string) => boolean
  /**
   * Shows text the component makes as a preview under the selection (or the whole text), which
   * the person replaces it with, inserts below, copies, makes again or discards. Nothing in the
   * field changes before they choose; the selection stays marked meanwhile, and a selection
   * someone changed in between is never replaced. `false` when the field cannot show it (gone,
   * read-only); the result is then not asked for.
   */
  readonly offer: (offer: TextOffer) => boolean
}

/** Text offered for a field (`TextField.offer`). */
export interface TextOffer {
  /** What it is, as the preview's heading: "Shorter". */
  readonly title: string
  /**
   * Makes the text, in Markdown: at once, on Try again and when `choice` changes. A rejection
   * shows its message, which says what to do; `signal` aborts when the person discards it.
   */
  readonly result: (signal: AbortSignal, choice: string | null) => Promise<string>
  /** One choice the person may change, which makes the text again (the language of a translation). */
  readonly choice?: {
    readonly label: string
    readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>
    readonly value: string
  }
  /** `false`: the text goes beside the original only (a summary): no Replace. */
  readonly replaces?: boolean
}

/**
 * What the person has open, followed live: the project and the item of the page, what is selected
 * on it (cards of a board, rows of a list), and the text field they last wrote in, while it is
 * still on the screen.
 */
export interface OpenContext {
  /** The app path of the page. */
  readonly path: string
  readonly project: OpenItem | null
  /** The task, doc or channel the page (or the pane beside it) shows. */
  readonly item: OpenItem | null
  readonly selection: ReadonlyArray<OpenItem>
  readonly field: TextField | null
}

/** What last asked a panel to open, with its own data (`context.panels.open(id, data)`). */
export interface PanelRequest {
  /** Grows with each request, so the same data asked twice is still a new request. */
  readonly id: number
  readonly data: unknown
}

/**
 * A panel of the whole app (`contributes.panels`): one at a time, opened from the top bar, a
 * command or a shortcut, beside the page on wide screens and over it on tablets and phones. It
 * stays open from page to page; what is open comes in `open`, as an update.
 */
export interface PanelProps {
  readonly open: OpenContext
  readonly request: PanelRequest | null
  /** `side`: beside the page; `over`: over it, a sheet on phones. */
  readonly layout: "side" | "over"
  /** Closes it; focus goes back to where it was before it opened. */
  readonly close: () => void
}

/**
 * Where an action is offered (`contributes.actions[].on`):
 * - `selection`, `text`: selected text, or the whole text, of an editor (a doc, a task's
 *   description, a comment);
 * - `composer`: a message being written;
 * - `column`: a column of a board; `channel`, `task`, `doc`: those items' menus;
 * - `calendar`: a span of days a component shows (`period`), such as a calendar's week;
 * - `event`: an event a component shows, such as a calendar's.
 *
 * `calendar` and `event` are drawn by the components that show them (`context.actionsFor`).
 */
export const ACTION_PLACES = [
  "selection",
  "text",
  "composer",
  "column",
  "channel",
  "task",
  "doc",
  "calendar",
  "event",
] as const
export type ActionPlace = (typeof ACTION_PLACES)[number]

/** From `from` to `to`, ISO 8601 instants, `to` excluded. */
export interface Period {
  readonly from: string
  readonly to: string
}

/** What a component offering actions on its own item says about it (`context.actionsFor`). */
export interface ActionOn {
  readonly item: OpenItem | null
  /** For `calendar`: the days shown; for `event`: when it is, an all-day event's whole days. */
  readonly period?: Period
}

/** An action the app has for an item, as a component draws it (`context.actionsFor`). */
export interface OfferedAction {
  /** Unique among every action: `<component>:<action>`. */
  readonly id: string
  /** In the reader's language. */
  readonly label: string
  /** A Lucide icon name. */
  readonly icon: string
  readonly run: () => void
}

/** What an action runs on. */
export interface ActionTarget {
  readonly place: ActionPlace
  /** The item it is offered on (the doc of a selection, the column, the channel, the event). */
  readonly item: OpenItem | null
  readonly project: OpenItem | null
  /** For `calendar`: the days shown; for `event`: when it is, an all-day event's whole days. */
  readonly period?: Period
  /**
   * For `selection`, `text` and `composer`: the field, to read its text and give text back with
   * `insert` or `replace`, also after the action has waited for an answer.
   */
  readonly field: TextField | null
}

/**
 * One action (`contributes.actions`). A function runs it; the object form also says, live,
 * whether it is offered (`shown`, say a feature an admin turned off), still under `available`.
 */
export type ComponentAction =
  | ((target: ActionTarget, context: WebContext) => void | Promise<void>)
  | {
      readonly run: (target: ActionTarget, context: WebContext) => void | Promise<void>
      readonly shown?: (context: WebContext) => Readable<boolean>
    }

/** Opening and closing its own panels (`contributes.panels`). */
export interface ComponentPanels {
  /** Opens panel `id` (closing any other one), handing it `data` as a new `request`. */
  readonly open: (id: string, data?: unknown) => void
  /** Closes panel `id` if it is the open one. */
  readonly close: (id: string) => void
  /** Opens it when closed, closes it when open. */
  readonly toggle: (id: string) => void
  /** Whether panel `id` is open now. */
  readonly isOpen: (id: string) => Readable<boolean>
}

/**
 * A component's web module. Every key implements a place its manifest declares, by the same id;
 * the host refuses a module that implements a place the manifest does not declare or leaves one
 * out.
 */
export interface ComponentWeb {
  /**
   * Whether its places apply to this person now; a `Readable` changes it live. While `false`,
   * nothing of it shows: no navigation, command, shortcut, menu entry, panel, action, slot or
   * slash command; only its workspace settings, for those who configure it. `"settings"` keeps the
   * person's own settings too.
   */
  readonly available?: (context: WebContext) => Availability | Readable<Availability>
  /** By panel id (`contributes.panels`). */
  readonly panels?: Readonly<Record<string, SlotSource<PanelProps>>>
  /** By action id (`contributes.actions`). */
  readonly actions?: Readonly<Record<string, ComponentAction>>
  /** By page path (`contributes.pages`). */
  readonly pages?: Readonly<Record<string, SlotSource<PageProps>>>
  /**
   * By page path: the GETs below the component's API the page makes first that depend on its
   * address or the person (a range of dates), when the manifest's `reads` cannot name them. The
   * app starts them as soon as the module is loaded, with the page's own code.
   */
  readonly reads?: Readonly<
    Record<string, (page: PageAddress, context: WebContext) => ReadonlyArray<string>>
  >
  /** Panels beside the host-rendered settings forms (`contributes.settings.panels`). */
  readonly settings?: Readonly<
    Partial<Record<"workspace" | "user" | "project", SlotSource<SettingsPanelProps>>>
  >
  /** By block type (`contributes.docBlocks`). */
  readonly docBlocks?: Readonly<Record<string, SlotSource<DocBlockProps>>>
  /** By item type name (`contributes.itemTypes` with `embed`). */
  readonly embeds?: Readonly<Record<string, SlotSource<EmbedProps>>>
  /** By section id (`contributes.sections`). */
  readonly sections?: Readonly<Record<string, SlotSource<SectionProps>>>
  /** By link id (`contributes.links` with `card`). */
  readonly linkCards?: Readonly<Record<string, SlotSource<LinkCardProps>>>
  /** Its sign-in screen (`contributes.signIn`). */
  readonly signIn?: SlotSource<SignInProps>
  /** By view id (`contributes.sideViews`). */
  readonly sideViews?: Readonly<Record<string, SlotSource<SideViewProps>>>
  /** By view id (`contributes.projectViews`). */
  readonly projectViews?: Readonly<Record<string, SlotSource<ProjectViewProps>>>
  /** Signs on tasks' cards, by id (`contributes.taskMarks`). */
  readonly taskMarks?: Readonly<Record<string, TaskMarks>>
  /** The count beside a navigation entry, by its page (`navigation` with `badge`). */
  readonly badges?: Readonly<Record<string, (context: WebContext) => Readable<number>>>
  /** By command id (`contributes.commands`); shortcuts run commands too. */
  readonly commands?: Readonly<Record<string, (context: WebContext) => void | Promise<void>>>
  /** By id (`contributes.slashCommands`): Markdown inserted at the cursor, or `null`. */
  readonly slashCommands?: Readonly<
    Record<string, (context: WebContext) => Promise<string | null> | string | null>
  >
  /** By menu entry id (`contributes.menus`). */
  readonly menus?: Readonly<
    Record<string, (target: MenuTarget, context: WebContext) => void | Promise<void>>
  >
  /** Where its notification kinds open, by kind: an app path, or `null` for nowhere. */
  readonly notifications?: Readonly<Record<string, (target: NotificationTarget) => string | null>>
}

/** The address a page opens at, for the reads it names ahead (`ComponentWeb.reads`). */
export interface PageAddress {
  /** The page's parameters (`:id`). */
  readonly params: Readonly<Record<string, string>>
  readonly search: URLSearchParams
}

/** Types a component's web module; returns it unchanged. */
export const defineWeb = (web: ComponentWeb): ComponentWeb => web

/** A `Readable` from a starting value; `set` changes it. For `available` and badges. */
export const writable = <T>(initial: T): Readable<T> & { readonly set: (next: T) => void } => {
  let current = initial
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set: (next) => {
      if (Object.is(next, current)) return
      current = next
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
