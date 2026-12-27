import { Fragment } from "react"
import { useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { Link, useMatches, useRouterState } from "@tanstack/react-router"
import { t as tMacro } from "@lingui/core/macro"
import type { ChannelId, DocId } from "@audit/domain/ids"
import type { DocNode } from "@audit/domain/docs/schema"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@audit/ui/breadcrumb.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Menu, MenuContent, MenuLinkItem, MenuSeparator, MenuTrigger } from "@audit/ui/menu.tsx"
import { ArrowLeft, ChevronsUpDown, MoreHorizontal } from "lucide-react"
import { channelsQuery } from "@audit/web-core/chat/queries"
import { channelHref, docHref } from "@audit/web-core/entity-links"
import { projectsQuery } from "@audit/web-core/queries"
import { channelTitle } from "@audit/web-core/chat/channel-title"
import { docQuery, docTreeQuery } from "@audit/web-core/docs/queries"
import { useKnownComponents } from "../../lib/extensions/known.ts"
import type { Crumb, CrumbSwitcher } from "./crumbs.ts"
import { isEntryActive, navEntriesFor } from "@audit/web-core/navigation"
import { useNavigationEntries } from "./navigation.tsx"

/** Project pages a project switch keeps; anything else opens the other project's board. */
const PROJECT_PAGES: ReadonlyArray<string> = ["board", "list", "calendar", "docs", "graph"]

/**
 * The breadcrumbs of the current page, `type · object` first: each route contributes crumbs
 * through `staticData.crumb`, an open doc adds its folder path and title, an open channel adds
 * Chat and the channel. Pages without any show the registry name of their place. `null` until
 * the Lingui instance the labels use is active.
 */
export function useCrumbs(): ReadonlyArray<Crumb> | null {
  const { i18n } = useLingui()
  const matches = useMatches()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const projects = useQuery(projectsQuery)
  const entries = useNavigationEntries()
  // Component pages name themselves from the enabled list: re-read when it arrives.
  useKnownComponents()
  const routeParams = matches.map(
    (match) => match.params as Readonly<Record<string, string | undefined>>,
  )
  const docId = routeParams.find((params) => params.docId !== undefined)?.docId
  const channelId = routeParams.find((params) => params.channelId !== undefined)?.channelId
  const projectKey = routeParams.find((params) => params.key !== undefined)?.key ?? null
  const docCrumbs = useDocCrumbs(docId as DocId | undefined, projectKey)
  const channels = useQuery({ ...channelsQuery, enabled: channelId !== undefined })

  if (!i18n.locale) return null

  const crumbs: Array<Crumb> = []
  for (const match of matches) {
    const crumb = match.staticData.crumb?.({
      params: match.params as Readonly<Record<string, string>>,
      projects: projects.data,
    })
    if (crumb === undefined) continue
    if ("label" in crumb) crumbs.push(crumb)
    else crumbs.push(...crumb)
  }
  crumbs.push(...docCrumbs)
  if (channelId !== undefined) {
    const channel = channels.data?.find((candidate) => candidate.id === channelId)
    crumbs.push(
      { label: tMacro`Chat`, to: "/chat" },
      {
        label: channel === undefined ? "…" : channelTitle(channel),
        to: channelHref(channelId),
        switcher: { kind: "channel", channelId },
      },
    )
  }
  if (crumbs.length === 0) {
    const place = navEntriesFor(entries, "sidebar", { admin: true, manager: true }, "workspace")
      .filter((entry) => isEntryActive(entry, pathname, undefined))
      .at(-1)
    if (place !== undefined) crumbs.push({ label: place.label() })
  }
  return crumbs
}

/**
 * Crumbs for an open doc: the Docs index and its folder path, the nearest with a switcher to the
 * docs beside it; the doc's name is in its tab and title. All ancestors but the nearest fold into
 * a menu. Empty until it has loaded.
 */
function useDocCrumbs(docId: DocId | undefined, projectKey: string | null): Array<Crumb> {
  const doc = useQuery({ ...docQuery(docId ?? ("" as DocId)), enabled: docId !== undefined })
  const tree = useQuery({
    ...docTreeQuery(doc.data?.projectId ?? null),
    enabled: doc.data !== undefined,
  })
  if (docId === undefined || doc.data === undefined) return []
  const byId = new Map<string, DocNode>((tree.data ?? []).map((node) => [node.id, node] as const))
  const ancestors: Array<DocNode> = []
  let parent = byId.get(doc.data.parentId)
  while (parent !== undefined && !ancestors.includes(parent)) {
    ancestors.unshift(parent)
    parent = byId.get(parent.parentId)
  }
  // The note's own name is left to its tab and inline title; its folder (or Docs) carries the
  // switcher to the notes beside it.
  const crumbs: Array<Crumb> = [
    { label: tMacro`Docs`, to: projectKey === null ? "/docs" : `/p/${projectKey}/docs` },
    ...ancestors.map((node, index) => ({
      label: node.title,
      to: docHref(node.id, projectKey),
      collapsed: index < ancestors.length - 1,
    })),
  ]
  const folder = crumbs.length - 1
  crumbs[folder] = { ...crumbs[folder]!, switcher: { kind: "doc", docId } }
  return crumbs
}

type Segment =
  | { readonly kind: "crumb"; readonly crumb: Crumb }
  | { readonly kind: "folded"; readonly crumbs: ReadonlyArray<Crumb> }

/** Runs of collapsed crumbs become one folded segment. */
const segmentsOf = (crumbs: ReadonlyArray<Crumb>): ReadonlyArray<Segment> => {
  const segments: Array<Segment> = []
  for (const crumb of crumbs) {
    const last = segments.at(-1)
    if (crumb.collapsed !== true) segments.push({ kind: "crumb", crumb })
    else if (last?.kind === "folded")
      segments[segments.length - 1] = { kind: "folded", crumbs: [...last.crumbs, crumb] }
    else segments.push({ kind: "folded", crumbs: [crumb] })
  }
  return segments
}

const switchTriggerClass = "size-6 shrink-0 text-fg-muted max-md:size-11"

function ProjectSwitch({ projectKey }: { readonly projectKey: string }) {
  const { t } = useLingui()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const projects = useQuery(projectsQuery)
  const page = /^\/p\/[^/]+\/([^/]+)/.exec(pathname)?.[1] ?? "board"
  const target = PROJECT_PAGES.includes(page) ? page : "board"
  const choices = (projects.data ?? []).filter(
    (project) => project.status === "active" || project.key === projectKey,
  )
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="icon-xs" className={switchTriggerClass} />}
        aria-label={t`Switch project`}
      >
        <ChevronsUpDown aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
        {choices.map((project) => {
          // Widened from the template type, which the router's path union does not list.
          const href: string = `/p/${project.key}/${target}`
          return (
            <MenuLinkItem
              key={project.id}
              render={<Link to={href} />}
              aria-current={project.key === projectKey ? "page" : undefined}
              className="aria-[current=page]:font-medium"
            >
              <span className="w-10 shrink-0 font-mono text-xs text-fg-muted">{project.key}</span>
              <span className="truncate">{project.name === "" ? project.key : project.name}</span>
            </MenuLinkItem>
          )
        })}
        <MenuSeparator />
        <MenuLinkItem render={<Link to="/projects" />}>{t`View all projects`}</MenuLinkItem>
      </MenuContent>
    </Menu>
  )
}

function DocSwitch({ docId }: { readonly docId: string }) {
  const { t } = useLingui()
  const doc = useQuery(docQuery(docId as DocId))
  const tree = useQuery({
    ...docTreeQuery(doc.data?.projectId ?? null),
    enabled: doc.data !== undefined,
  })
  const projects = useQuery(projectsQuery)
  const projectKey =
    projects.data?.find((project) => project.id === doc.data?.projectId)?.key ?? null
  const siblings = (tree.data ?? [])
    .filter((node) => node.parentId === doc.data?.parentId)
    .toSorted((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0))
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="icon-xs" className={switchTriggerClass} />}
        aria-label={t`Switch to a doc in this folder`}
      >
        <ChevronsUpDown aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
        {siblings.map((node) => (
          <MenuLinkItem
            key={node.id}
            render={<Link to={docHref(node.id, projectKey)} />}
            aria-current={node.id === docId ? "page" : undefined}
            className="aria-[current=page]:font-medium"
          >
            <span className="truncate">{node.title}</span>
          </MenuLinkItem>
        ))}
      </MenuContent>
    </Menu>
  )
}

function ChannelSwitch({ channelId }: { readonly channelId: string }) {
  const { t } = useLingui()
  const channels = useQuery(channelsQuery)
  const choices = (channels.data ?? []).filter(
    (channel) => channel.isMember && channel.archivedAt === null,
  )
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="icon-xs" className={switchTriggerClass} />}
        aria-label={t`Switch channel`}
      >
        <ChevronsUpDown aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
        {choices.map((channel) => (
          <MenuLinkItem
            key={channel.id}
            render={<Link to="/c/$channelId" params={{ channelId: channel.id as ChannelId }} />}
            aria-current={channel.id === channelId ? "page" : undefined}
            className="aria-[current=page]:font-medium"
          >
            <span className="truncate">{channelTitle(channel)}</span>
          </MenuLinkItem>
        ))}
      </MenuContent>
    </Menu>
  )
}

function Switch({ switcher }: { readonly switcher: CrumbSwitcher }) {
  switch (switcher.kind) {
    case "project":
      return <ProjectSwitch projectKey={switcher.projectKey} />
    case "doc":
      return <DocSwitch docId={switcher.docId} />
    case "channel":
      return <ChannelSwitch channelId={switcher.channelId} />
  }
}

function FoldedCrumbs({ crumbs }: { readonly crumbs: ReadonlyArray<Crumb> }) {
  const { t } = useLingui()
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="icon-xs" className={switchTriggerClass} />}
        aria-label={t`Show folders`}
      >
        <MoreHorizontal aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="start" className="w-56">
        {crumbs.map((crumb) => (
          <MenuLinkItem key={`${crumb.to}-${crumb.label}`} render={<Link to={crumb.to ?? "/"} />}>
            <span className="truncate">{crumb.label}</span>
          </MenuLinkItem>
        ))}
      </MenuContent>
    </Menu>
  )
}

/** The label of one crumb: a link, or the current page when it is the last one. */
function CrumbLabel({ crumb, current }: { readonly crumb: Crumb; readonly current: boolean }) {
  if (current || crumb.to === undefined) {
    return (
      <BreadcrumbPage className="truncate font-medium text-fg" title={crumb.label}>
        {crumb.label}
      </BreadcrumbPage>
    )
  }
  return (
    <Link
      to={crumb.to}
      className="truncate rounded-sm hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
      title={crumb.label}
    >
      {crumb.label}
    </Link>
  )
}

/**
 * Header breadcrumbs from 768 px: the place type, then the object with its switcher, then the
 * page. Deeper doc folders fold into a menu.
 */
export function Breadcrumbs({ className }: { readonly className?: string }) {
  const crumbs = useCrumbs()
  if (crumbs === null || crumbs.length === 0) return null
  const segments = segmentsOf(crumbs)
  const lastIndex = segments.length - 1
  return (
    <Breadcrumb className={`min-w-0 ${className ?? ""}`}>
      <BreadcrumbList className="flex-nowrap gap-1">
        {segments.map((segment, index) => {
          const isLast = index === lastIndex
          return (
            <Fragment key={index}>
              <BreadcrumbItem
                className={`min-w-0 gap-0.5 ${isLast ? "shrink" : "max-w-56 shrink-[2]"}`}
              >
                {segment.kind === "folded" ? (
                  <FoldedCrumbs crumbs={segment.crumbs} />
                ) : (
                  <>
                    <CrumbLabel crumb={segment.crumb} current={isLast} />
                    {segment.crumb.switcher !== undefined && (
                      <Switch switcher={segment.crumb.switcher} />
                    )}
                  </>
                )}
              </BreadcrumbItem>
              {!isLast && <BreadcrumbSeparator />}
            </Fragment>
          )
        })}
      </BreadcrumbList>
    </Breadcrumb>
  )
}

/**
 * Phones: Back to the crumb before the object, then the object's name and its switcher. The
 * object is the last crumb with a switcher, or the last crumb.
 */
export function MobileCrumb({ className }: { readonly className?: string }) {
  const { t } = useLingui()
  const crumbs = useCrumbs()
  if (crumbs === null || crumbs.length === 0) return null
  const objectIndex = crumbs.findLastIndex((crumb) => crumb.switcher !== undefined)
  const index = objectIndex === -1 ? crumbs.length - 1 : objectIndex
  const object = crumbs[index]
  const back = crumbs
    .slice(0, index)
    .findLast((crumb) => crumb.to !== undefined && crumb.collapsed !== true)
  if (object === undefined) return null
  const backLabel = back?.label ?? ""
  return (
    <div className={`flex min-w-0 items-center gap-1 ${className ?? ""}`}>
      {back?.to !== undefined && (
        <Button
          variant="ghost"
          size="icon"
          render={<Link to={back.to} />}
          aria-label={t`Back to ${backLabel}`}
          className="shrink-0"
        >
          <ArrowLeft aria-hidden="true" className="rtl:-scale-x-100" />
        </Button>
      )}
      <span className="min-w-0 truncate px-1 text-base font-semibold text-fg" title={object.label}>
        {object.label}
      </span>
      {object.switcher !== undefined && <Switch switcher={object.switcher} />}
    </div>
  )
}
