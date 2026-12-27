/**
 * The GraphQL GitHub is asked: one query per batch of keys of one installation, each key under
 * its own alias, and the picker's search. The shapes here are what `cards.ts` turns into cards.
 */

const FRAGMENTS: Readonly<Record<string, string>> = {
  Who: "fragment Who on Actor { login avatarUrl }",
  Labels: "fragment Labels on Labelable { labels(first: 20) { nodes { name color } } }",
  Issue: `fragment Issue on Issue {
  __typename number title state stateReason url updatedAt comments { totalCount }
  repository { databaseId nameWithOwner isPrivate visibility }
  author { ...Who } assignees(first: 10) { nodes { login avatarUrl } } ...Labels
}`,
  Pull: `fragment Pull on PullRequest {
  __typename number title state isDraft merged url updatedAt reviewDecision
  comments { totalCount } additions deletions changedFiles
  repository { databaseId nameWithOwner isPrivate visibility }
  author { ...Who } assignees(first: 10) { nodes { login avatarUrl } } ...Labels
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`,
  Repo: `fragment Repo on Repository {
  databaseId nameWithOwner isPrivate visibility url description stargazerCount pushedAt
  primaryLanguage { name } owner { login avatarUrl }
}`,
  Commit: `fragment Commit on Commit {
  __typename oid messageHeadline committedDate url
  author { name user { login avatarUrl } } statusCheckRollup { state }
}`,
  Release: `fragment Release on Release {
  name tagName url isPrerelease isDraft publishedAt author { login avatarUrl }
}`,
}

/** The operation with the fragments it spreads, and theirs: GraphQL refuses unused ones. */
export const withFragments = (operation: string): string => {
  const used = new Set<string>()
  const visit = (text: string) => {
    for (const [, name] of text.matchAll(/\.\.\.([A-Z][A-Za-z]*)/g)) {
      if (name === undefined || used.has(name) || FRAGMENTS[name] === undefined) continue
      used.add(name)
      visit(FRAGMENTS[name])
    }
  }
  visit(operation)
  return [operation, ...[...used].map((name) => FRAGMENTS[name])].join("\n")
}

export interface GqlPerson {
  readonly login: string
  readonly avatarUrl?: string
}

export interface GqlRepoRef {
  readonly databaseId: number
  readonly nameWithOwner: string
  readonly isPrivate: boolean
  readonly visibility?: string
}

interface Common {
  readonly number: number
  readonly title: string
  readonly state: string
  readonly url: string
  readonly updatedAt: string
  readonly repository: GqlRepoRef
  readonly author: GqlPerson | null
  readonly assignees: { readonly nodes: ReadonlyArray<GqlPerson> }
  readonly labels: {
    readonly nodes: ReadonlyArray<{ readonly name: string; readonly color: string }>
  }
  readonly comments: { readonly totalCount: number }
}

export interface GqlIssue extends Common {
  readonly __typename: "Issue"
  readonly stateReason: string | null
}

export interface GqlPull extends Common {
  readonly __typename: "PullRequest"
  readonly isDraft: boolean
  readonly merged: boolean
  readonly reviewDecision: string | null
  readonly additions: number
  readonly deletions: number
  readonly changedFiles: number
  readonly commits: {
    readonly nodes: ReadonlyArray<{
      readonly commit: { readonly statusCheckRollup: { readonly state: string } | null }
    }>
  }
}

export interface GqlRepository extends GqlRepoRef {
  readonly url: string
  readonly description: string | null
  readonly stargazerCount: number
  readonly pushedAt: string | null
  readonly primaryLanguage: { readonly name: string } | null
  readonly owner: GqlPerson
}

export interface GqlCommit {
  readonly __typename: "Commit"
  readonly oid: string
  readonly messageHeadline: string
  readonly committedDate: string
  readonly url: string
  readonly author: { readonly name: string | null; readonly user: GqlPerson | null } | null
  readonly statusCheckRollup: { readonly state: string } | null
}

export interface GqlRelease {
  readonly name: string | null
  readonly tagName: string
  readonly url: string
  readonly isPrerelease: boolean
  readonly isDraft: boolean
  readonly publishedAt: string | null
  readonly author: GqlPerson | null
}

/** One alias's answer: the repository, with what the key asked of it. */
export type GqlAnswer = GqlRepository & {
  readonly item?: GqlIssue | GqlPull | null
  readonly commit?: GqlCommit | null
  readonly release?: GqlRelease | null
} & Readonly<Record<`file${number}`, { readonly __typename: string } | null | undefined>>

export const SEARCH = withFragments(`
query Search($q: String!, $n: Int!) {
  search(query: $q, type: ISSUE, first: $n) { nodes { ...Issue ...Pull } }
}`)
