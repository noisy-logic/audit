import { t as tMacro } from "@lingui/core/macro"
import { Plural, Trans, useLingui } from "@lingui/react/macro"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { Option, Schema } from "effect"
import { useState, type FormEvent, type ReactNode } from "react"
import { EntityId, UserId } from "@audit/domain/ids"
import type { AccessGrant, PersonGrant } from "@audit/domain/admin/schema"
import { Badge } from "@audit/ui/badge.tsx"
import { Button } from "@audit/ui/button.tsx"
import { Input } from "@audit/ui/input.tsx"
import { Label } from "@audit/ui/label.tsx"
import { Select } from "@audit/ui/select.tsx"
import {
  Table,
  TableBody,
  TableCard,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@audit/ui/table.tsx"
import { KeyRound, Lock, Search, UserRound } from "lucide-react"
import { EmptyState, ErrorMessage, LoadingRows, PageHeader } from "../components/feedback.tsx"
import { fieldWidth } from "../components/form.tsx"
import { EntityChip } from "../components/mentions/entity-chip.tsx"
import { applySearchPatch, TableSkeleton, type SearchPatch } from "../components/settings/parts.tsx"
import { callApi } from "../lib/api.ts"
import { keys, membersQuery, teamsQuery } from "../lib/queries.ts"

/** The item and the person under review, in the URL so a review can be shared. */
const AccessSearch = Schema.Struct({
  item: Schema.optionalKey(Schema.String),
  person: Schema.optionalKey(Schema.String),
})
type AccessSearch = typeof AccessSearch.Type

export const Route = createFileRoute("/_app/admin/access")({
  validateSearch: Schema.toStandardSchemaV1(AccessSearch),
  staticData: { crumb: () => ({ label: tMacro`Access review` }) },
  component: AccessPage,
})

const decodeEntityId = Schema.decodeUnknownOption(EntityId)
const decodeUserId = Schema.decodeUnknownOption(UserId)

function AccessPage() {
  const { t } = useLingui()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const patch = (next: SearchPatch<AccessSearch>) =>
    void navigate({ search: (previous) => applySearchPatch(previous, next), replace: true })

  return (
    <>
      <PageHeader
        title={t`Access review`}
        description={t`See who can reach an item, and what a person can reach. Read only.`}
      />
      <div className="space-y-10">
        <ItemAccess
          entityId={Option.getOrUndefined(decodeEntityId(search.item))}
          raw={search.item}
          onLookup={(item) => patch({ item })}
        />
        <PersonAccess
          userId={Option.getOrUndefined(decodeUserId(search.person))}
          onPick={(person) => patch({ person })}
        />
      </div>
    </>
  )
}

interface Names {
  readonly member: (id: string | null) => string
  readonly team: (id: string | null) => string
}

function useNames(): Names {
  const { t } = useLingui()
  const members = useQuery(membersQuery)
  const teams = useQuery(teamsQuery)
  return {
    member: (id: string | null): string =>
      id === null
        ? t`Unknown`
        : (members.data?.find((member) => member.userId === id)?.displayName ?? id),
    team: (id: string | null): string =>
      teams.data?.find((team) => team.id === id)?.name ?? id ?? t`Unknown`,
  }
}

function Section({
  id,
  title,
  description,
  children,
}: {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly children: ReactNode
}) {
  return (
    <section aria-labelledby={id} className="space-y-4">
      <div className="space-y-1">
        <h2 id={id} className="text-lg font-semibold text-fg-strong">
          {title}
        </h2>
        <p className="text-fg-muted">{description}</p>
      </div>
      {children}
    </section>
  )
}

function ItemAccess({
  entityId,
  raw,
  onLookup,
}: {
  readonly entityId: EntityId | undefined
  readonly raw: string | undefined
  readonly onLookup: (item: string) => void
}) {
  const { t } = useLingui()
  const names = useNames()
  const [draft, setDraft] = useState(raw ?? "")
  const [invalid, setInvalid] = useState(false)

  const item = useQuery({
    queryKey:
      entityId === undefined
        ? ["admin", "access", "items", "none"]
        : keys.adminAccessItem(entityId),
    queryFn: () => callApi((api) => api.admin.accessItem({ params: { entityId: entityId! } })),
    enabled: entityId !== undefined,
    retry: false,
  })

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const value = draft.trim()
    if (Option.isNone(decodeEntityId(value))) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    onLookup(value)
  }

  return (
    <Section
      id="item-access"
      title={t`Item access`}
      description={t`Enter an item ID to see its direct grants and effective access.`}
    >
      <form className="flex flex-wrap items-end gap-2" onSubmit={onSubmit}>
        <div className={`space-y-2 ${fieldWidth.lg}`}>
          <Label htmlFor="entityId">
            <Trans>Item ID</Trans>
          </Label>
          <Input
            id="entityId"
            className="font-mono text-sm"
            value={draft}
            autoComplete="off"
            placeholder={t`Copy it from the item's link`}
            onChange={(event) => setDraft(event.currentTarget.value)}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? "entityId-error" : undefined}
          />
        </div>
        <Button type="submit" variant="outline">
          <Search aria-hidden="true" />
          <Trans>Look up</Trans>
        </Button>
        {invalid && (
          <p id="entityId-error" role="alert" className="basis-full text-sm text-danger">
            <Trans>That is not a valid item ID.</Trans>
          </p>
        )}
      </form>
      {entityId === undefined ? (
        <EmptyState size="sm" icon={KeyRound} title={t`Look up an item to see who can reach it.`} />
      ) : item.isPending ? (
        <TableCard>
          <TableSkeleton rows={3} label={t`Loading access`} />
        </TableCard>
      ) : item.isError ? (
        <ErrorMessage error={item.error} onRetry={() => void item.refetch()} />
      ) : (
        <div className="space-y-4">
          <p className="flex flex-wrap items-center gap-2">
            <EntityChip
              id={item.data.entityId}
              type={item.data.entityType}
              label={item.data.entityTitle}
            />
            <Badge variant="outline">{item.data.entityType}</Badge>
            {item.data.restricted && (
              <Badge variant="secondary">
                <Lock aria-hidden="true" />
                {t`Restricted boundary`}
              </Badge>
            )}
          </p>
          <TableCard toolbar={<h3 className="font-medium text-fg-strong">{t`Grants`}</h3>}>
            {item.data.grants.length === 0 ? (
              <p className="p-4 text-fg-muted">
                <Trans>No grants on this item or its containers.</Trans>
              </p>
            ) : (
              <Table stacked>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <Trans>Principal</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>Role</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>Path</Trans>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {item.data.grants.map((grant, index) => (
                    <TableRow key={index}>
                      <TableCell label={t`Principal`} className="font-medium">
                        <GrantPrincipal grant={grant} names={names} />
                      </TableCell>
                      <TableCell label={t`Role`}>{grant.role}</TableCell>
                      <TableCell label={t`Path`}>
                        <GrantPath grant={grant} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </TableCard>
          <TableCard
            toolbar={<h3 className="font-medium text-fg-strong">{t`Effective access`}</h3>}
          >
            {item.data.effective.length === 0 ? (
              <p className="p-4 text-fg-muted">
                <Trans>No active member can reach this item.</Trans>
              </p>
            ) : (
              <Table stacked>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <Trans>Person</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>Role</Trans>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {item.data.effective.map((entry) => (
                    <TableRow key={entry.userId}>
                      <TableCell label={t`Person`}>{names.member(entry.userId)}</TableCell>
                      <TableCell label={t`Role`} className="text-fg-muted">
                        {entry.role}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </TableCard>
        </div>
      )}
    </Section>
  )
}

function PersonAccess({
  userId,
  onPick,
}: {
  readonly userId: UserId | undefined
  readonly onPick: (person: string) => void
}) {
  const { t } = useLingui()
  const members = useQuery(membersQuery)
  const [query, setQuery] = useState("")

  const person = useQuery({
    queryKey:
      userId === undefined ? ["admin", "access", "people", "none"] : keys.adminAccessPerson(userId),
    queryFn: () => callApi((api) => api.admin.accessPerson({ params: { userId: userId! } })),
    enabled: userId !== undefined,
    retry: false,
  })

  const text = query.trim().toLocaleLowerCase()
  const grants = (person.data?.grants ?? []).filter(
    (grant) =>
      text === "" ||
      grant.entityTitle.toLocaleLowerCase().includes(text) ||
      grant.entityType.toLocaleLowerCase().includes(text),
  )

  return (
    <Section
      id="person-access"
      title={t`Person access`}
      description={t`Choose a person to see every container they can reach and why.`}
    >
      {members.isPending ? (
        <LoadingRows rows={1} />
      ) : members.isError ? (
        <ErrorMessage error={members.error} onRetry={() => void members.refetch()} />
      ) : (
        <div className={`space-y-2 ${fieldWidth.lg}`}>
          <Label htmlFor="personId">
            <Trans>Person</Trans>
          </Label>
          <Select
            value={userId ?? null}
            onValueChange={onPick}
            id="personId"
            placeholder={t`Choose a person`}
            options={members.data.map((member) => ({
              value: member.userId,
              label: member.displayName,
            }))}
          />
        </div>
      )}
      {userId === undefined ? (
        <EmptyState
          size="sm"
          icon={UserRound}
          title={t`Choose a person to see what they can reach.`}
        />
      ) : person.isPending ? (
        <TableCard>
          <TableSkeleton rows={3} label={t`Loading access`} />
        </TableCard>
      ) : person.isError ? (
        <ErrorMessage error={person.error} onRetry={() => void person.refetch()} />
      ) : (
        <div className="space-y-4">
          <p>
            <Trans>Workspace role:</Trans>{" "}
            <Badge variant="secondary">{person.data.workspaceRole ?? t`None`}</Badge>
          </p>
          {person.data.grants.length === 0 ? (
            <EmptyState
              size="sm"
              icon={KeyRound}
              title={t`No containers are shared with this person.`}
            />
          ) : (
            <TableCard
              toolbar={
                <Input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  placeholder={t`Search containers`}
                  aria-label={t`Search containers`}
                  className="sm:max-w-64"
                />
              }
              footer={
                <span>
                  {grants.length === person.data.grants.length ? (
                    <Plural value={grants.length} one="# container" other="# containers" />
                  ) : (
                    <Trans>
                      {grants.length} of{" "}
                      <Plural
                        value={person.data.grants.length}
                        one="# container"
                        other="# containers"
                      />
                    </Trans>
                  )}
                </span>
              }
            >
              {grants.length === 0 ? (
                <p className="p-4 text-fg-muted">{t`No containers match.`}</p>
              ) : (
                <Table stacked>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        <Trans>Container</Trans>
                      </TableHead>
                      <TableHead>
                        <Trans>Role</Trans>
                      </TableHead>
                      <TableHead>
                        <Trans>Path</Trans>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {grants.map((grant, index) => (
                      <TableRow key={index}>
                        <TableCell label={t`Container`} className="max-w-80">
                          <span className="flex min-w-0 flex-wrap items-center gap-2">
                            <EntityChip
                              id={grant.entityId}
                              type={grant.entityType}
                              label={grant.entityTitle}
                            />
                            <span className="text-sm text-fg-muted">{grant.entityType}</span>
                          </span>
                        </TableCell>
                        <TableCell label={t`Role`}>{grant.role}</TableCell>
                        <TableCell label={t`Path`} className="whitespace-normal">
                          <PersonPath grant={grant} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </TableCard>
          )}
        </div>
      )}
    </Section>
  )
}

function GrantPrincipal({ grant, names }: { readonly grant: AccessGrant; readonly names: Names }) {
  const { t } = useLingui()
  switch (grant.principalType) {
    case "user":
      return names.member(grant.principalId)
    case "team":
      return t`Team ${names.team(grant.principalId)}`
    case "role":
      return t`Everyone with role ${grant.principalRole ?? ""}`
  }
}

/** Why the grant applies: a direct grant, a team, a role, or inherited from a container. */
function GrantPath({
  grant,
  restricted = false,
}: {
  readonly grant: AccessGrant
  readonly restricted?: boolean
}) {
  const { t } = useLingui()
  const label = (() => {
    switch (grant.source) {
      case "direct":
        return t`Direct`
      case "team":
        return t`Through team`
      case "role":
        return t`Through role`
      case "inherited":
        return t`Inherited from container`
    }
  })()
  return (
    <span className="flex flex-wrap gap-1.5">
      <Badge variant="outline">{label}</Badge>
      {restricted && <Badge variant="secondary">{t`Restricted boundary`}</Badge>}
    </span>
  )
}

/** How one person reaches a container: the path, whether it flows down, and what it stops at. */
function PersonPath({ grant }: { readonly grant: PersonGrant }) {
  const { t } = useLingui()
  return (
    <span className="flex flex-wrap gap-1.5">
      <GrantPath grant={grant} restricted={grant.restricted} />
      {grant.teamName !== null && <Badge variant="outline">{grant.teamName}</Badge>}
      <Badge variant="outline">
        {grant.scope === "container" ? t`Covers children` : t`This item only`}
      </Badge>
      {grant.restrictedChildren > 0 && (
        <Badge variant="secondary">
          {t`${grant.restrictedChildren} restricted children need their own grant`}
        </Badge>
      )}
    </span>
  )
}
