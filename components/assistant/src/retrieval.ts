/**
 * Retrieval over the items' indexed text, kept in `embeddings` as chunks. Core announces every
 * change (`ItemsIndexed`, a purge included); the chunks follow, read as the system with
 * `host.items.text` and embedded when the workspace has an embedding model. Every read for a
 * person filters by what they may read in the query itself (`host.items.readableSql`), so text
 * they may not read never reaches a ranking, a tool result or the model.
 */
import type {
  ComponentQueries,
  ItemText,
  RankedItem,
  ServerHost,
} from "@audit/component-sdk/server"
import type { Access } from "./access.ts"
import type { Config, ProviderConfig } from "./config.ts"
import { messageOf } from "./http.ts"
import type { Models } from "./models.ts"

/** About 500 tokens a chunk. */
const CHUNK_CHARS = 2000
/** Candidates kept from each ranking before they are fused. */
const POOL = 50
/** Items read with `host.items.text` at once (its own limit is 200). */
const TEXT_BATCH = 100
/** Chunks sent to the embedding model at once. */
const EMBED_BATCH = 64

export interface Chunk {
  readonly chunk: number
  readonly text: string
  /** The block id of the doc heading its section starts at; null outside one or without an id. */
  readonly anchor: string | null
  /** That heading's text; null outside a doc's section. */
  readonly heading: string | null
}

/** Text cut into pieces of about `max` characters on line ends. */
const splitLong = (text: string, max: number): ReadonlyArray<string> => {
  const lines: Array<string> = []
  for (const line of text.split("\n")) {
    for (let at = 0; at < line.length; at += max) lines.push(line.slice(at, at + max))
  }
  const pieces: Array<string> = []
  let current = ""
  for (const line of lines) {
    if (current !== "" && current.length + 1 + line.length > max) {
      pieces.push(current)
      current = line
    } else {
      current = current === "" ? line : `${current}\n${line}`
    }
  }
  if (current.trim() !== "") pieces.push(current)
  return pieces.map((piece) => piece.trim()).filter((piece) => piece !== "")
}

/**
 * An item's text in chunks of about `max` characters cut on line ends, the title before each. A
 * doc is cut at its headings first, and each chunk keeps its section's heading, so an answer can
 * cite `[[Doc#Heading]]`; a thread's replies follow its root.
 */
export const chunkItem = (
  item: Pick<ItemText, "title" | "text" | "replies" | "sections">,
  max = CHUNK_CHARS,
): ReadonlyArray<Chunk> => {
  const pieces =
    item.sections === undefined || item.sections.length === 0
      ? splitLong([item.text, ...item.replies.map((reply) => reply.text)].join("\n"), max).map(
          (text) => ({ text, anchor: null, heading: null }),
        )
      : item.sections.flatMap((section) =>
          splitLong([section.heading, section.text].filter((s) => s !== "").join("\n"), max).map(
            (text) => ({
              text,
              anchor: section.heading === "" ? null : section.anchor,
              heading: section.heading === "" ? null : section.heading,
            }),
          ),
        )
  // An item with no text still has its title to find it by.
  if (pieces.length === 0) return [{ chunk: 0, text: item.title, anchor: null, heading: null }]
  return pieces.map((piece, chunk) => ({ ...piece, chunk, text: `${item.title}\n${piece.text}` }))
}

/**
 * How an answer names a passage: `[[Title#Heading]]`, which the workspace resolves to the
 * heading's id for each reader; a heading a wikilink cannot carry is named by its id instead.
 */
export const citeOf = (title: string, heading: string | null, anchor: string | null): string => {
  if (heading === null) return `[[${title}]]`
  if (!/[[\]|#^]/.test(heading)) return `[[${title}#${heading}]]`
  return anchor === null ? `[[${title}]]` : `[[${title}#${anchor}]]`
}

const hashOf = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex")

const vectorLiteral = (vector: ReadonlyArray<number>) => `[${vector.join(",")}]`

/**
 * Reciprocal rank fusion of rankings of keys (by meaning, by words), best first: each ranking
 * gives a key `1 / (60 + rank)`, so a key both rank well beats one only one ranks first.
 */
export const fuse = (
  rankings: ReadonlyArray<ReadonlyArray<string>>,
): ReadonlyArray<readonly [string, number]> => {
  const scores = new Map<string, number>()
  for (const ranking of rankings) {
    for (const [position, key] of ranking.entries()) {
      scores.set(key, (scores.get(key) ?? 0) + 1 / (60 + position + 1))
    }
  }
  return [...scores].toSorted((a, b) => b[1] - a[1])
}

interface PassageRow {
  readonly entity_id: string
  readonly chunk: number
  readonly text: string
  readonly anchor: string | null
  readonly heading: string | null
}

/** A passage found for a person. */
export interface SearchHit {
  readonly itemId: string
  readonly type: string
  readonly title: string
  readonly text: string
  /** How an answer names it: a wikilink the workspace resolves for each reader. */
  readonly cite: string
}

export interface Retrieval {
  /**
   * Reads the items' text again and keeps their chunks in step; gone or deleted ones are dropped.
   * With `embed: false` no provider is asked: a chunk whose text changed waits for its vector.
   * Answers how many chunks lost a vector that way.
   */
  readonly index: (
    itemIds: ReadonlyArray<string>,
    options?: { readonly embed: boolean },
  ) => Promise<number>
  /** Drops what it kept of items purged for good. */
  readonly forget: (itemIds: ReadonlyArray<string>) => Promise<void>
  /** Passages for `query` among what `userId` may read, by meaning and by words. */
  readonly search: (
    userId: string,
    query: string,
    limit: number,
  ) => Promise<ReadonlyArray<SearchHit>>
  /** Core items by meaning for core's search, or nothing without an embedding model. */
  readonly rank: (input: {
    readonly userId: string
    readonly text: string
    readonly limit: number
  }) => Promise<ReadonlyArray<RankedItem>>
  /** Empties the chunks, fits the vectors to the current model and reads every item again. */
  readonly rebuild: () => Promise<number>
}

export const createRetrieval = (
  host: ServerHost,
  config: Config,
  access: Access,
  models: Models,
  queue: { readonly embed: (itemIds: ReadonlyArray<string>) => Promise<void> },
): Retrieval => {
  /** The embedding provider while semantic search is on, else `null`. */
  const embeddingProvider = async (): Promise<ProviderConfig | null> => {
    const settings = await config.settings()
    if (!settings.enabled || !settings.features.semantic_search) return null
    if (settings.embeddingProviderId === null) return null
    const provider = await config.providerConfig(settings.embeddingProviderId)
    return provider?.embeddingModel === null || provider?.embeddingDimensions === null
      ? null
      : provider
  }

  /**
   * The embedding provider whose vectors fit the column. One of another size (a model changed
   * since the last `rebuild`) is not used: passages are kept by their words until an admin
   * embeds everything again, rather than every job failing on the size.
   */
  const embedder = async (): Promise<ProviderConfig | null> => {
    const provider = await embeddingProvider()
    if (provider === null) return null
    const [column] = await host.db.query<{ type: string }>(
      `select format_type(atttypid, atttypmod) as type from pg_attribute
       where attrelid = 'embeddings'::regclass and attname = 'vector'`,
    )
    return column?.type === `halfvec(${provider.embeddingDimensions})` ? provider : null
  }

  const embed = async (
    provider: ProviderConfig,
    texts: ReadonlyArray<string>,
    userId: string | null,
  ) => {
    const usage = await access.reserve({
      userId,
      providerId: provider.id,
      feature: "embedding",
      model: provider.embeddingModel ?? "",
      estimate: texts.reduce((sum, text) => sum + Math.ceil(text.length / 4), 0),
    })
    const answer = await models.embed(provider, texts)
    await usage.settle({ inputTokens: answer.inputTokens, outputTokens: 0 })
    return answer.vectors
  }

  /**
   * Takes the items' locks until the transaction ends, in one order so two runs never wait on
   * each other in a circle. Whatever reads an item's text and writes its passages holds its lock
   * across both: a run for the same item elsewhere (an earlier change's job on another instance,
   * a purge) waits, and the last one reads the latest text, so an older text never replaces a
   * newer one.
   */
  const lockItems = async (tx: ComponentQueries, itemIds: ReadonlyArray<string>) => {
    await tx.query(
      `select count(pg_advisory_xact_lock(hashtext(key))) from (
         select distinct 'ai_index:' || id as key from unnest($1::text[]) as id order by key
       ) ordered`,
      [[...itemIds]],
    )
  }

  const forgetIn = async (tx: ComponentQueries, itemIds: ReadonlyArray<string>) => {
    if (itemIds.length === 0) return
    await tx.query("delete from embeddings where entity_id = any($1::uuid[])", [[...itemIds]])
  }

  const forget: Retrieval["forget"] = async (itemIds) => {
    if (itemIds.length === 0) return
    await host.db.transaction(async (tx) => {
      await lockItems(tx, itemIds)
      await forgetIn(tx, itemIds)
    })
  }

  /** The items' passages in step with their text, read under their locks; what to embed. */
  const writeBatch = async (
    tx: ComponentQueries,
    itemIds: ReadonlyArray<string>,
    provider: ProviderConfig | null,
  ) => {
    await lockItems(tx, itemIds)
    const items = await host.items.text(itemIds)
    const found = new Set(items.map((item) => item.id))
    await forgetIn(
      tx,
      itemIds.filter((id) => !found.has(id)),
    )
    const pending: Array<{ id: string; text: string }> = []
    let unembedded = 0
    for (const item of items) {
      if (item.deleted) {
        await forgetIn(tx, [item.id])
        continue
      }
      const chunks = chunkItem(item)
      const kept = new Map(
        (
          await tx.query<{
            chunk: number
            content_hash: string
            model: string | null
            anchor: string | null
            heading: string | null
          }>(
            "select chunk, content_hash, model, anchor, heading from embeddings where entity_id = $1",
            [item.id],
          )
        ).map((row) => [row.chunk, row]),
      )
      await tx.query("delete from embeddings where entity_id = $1 and chunk >= $2", [
        item.id,
        chunks.length,
      ])
      for (const chunk of chunks) {
        const hash = hashOf(chunk.text)
        const before = kept.get(chunk.chunk)
        if (before?.content_hash === hash) {
          // The same text under a heading whose id changed keeps its vector, with the new id.
          if (before.anchor !== chunk.anchor || before.heading !== chunk.heading) {
            await tx.query(
              "update embeddings set anchor = $3, heading = $4 where entity_id = $1 and chunk = $2",
              [item.id, chunk.chunk, chunk.anchor, chunk.heading],
            )
          }
          if (provider !== null && before.model !== provider.embeddingModel) {
            pending.push({ id: item.id, text: chunk.text })
          }
          continue
        }
        const id = crypto.randomUUID()
        await tx.query(
          `insert into embeddings (id, entity_id, chunk, text, anchor, heading, content_hash)
           values ($1, $2, $3, $4, $5, $6, $7)
           on conflict (entity_id, chunk) do update set text = excluded.text,
             anchor = excluded.anchor, heading = excluded.heading,
             content_hash = excluded.content_hash, vector = null, model = null`,
          [id, item.id, chunk.chunk, chunk.text, chunk.anchor, chunk.heading, hash],
        )
        if (provider !== null) pending.push({ id: item.id, text: chunk.text })
        else if ((before?.model ?? null) !== null) unembedded += 1
      }
    }
    return { pending, unembedded }
  }

  const indexBatch = async (itemIds: ReadonlyArray<string>, provider: ProviderConfig | null) => {
    const { pending, unembedded } = await host.db.transaction((tx) =>
      writeBatch(tx, itemIds, provider),
    )
    // Vectors after the commit, without the locks: the provider may take its time.
    if (provider === null) return unembedded
    for (let at = 0; at < pending.length; at += EMBED_BATCH) {
      const batch = pending.slice(at, at + EMBED_BATCH)
      const vectors = await embed(
        provider,
        batch.map((entry) => entry.text),
        null,
      )
      for (const [index, entry] of batch.entries()) {
        const vector = vectors[index]
        if (vector === undefined) continue
        // Only the chunk still holding that text: a newer edit may have replaced it meanwhile.
        await host.db.query(
          `update embeddings set vector = $3::halfvec, model = $4
           where entity_id = $1 and content_hash = $2`,
          [entry.id, hashOf(entry.text), vectorLiteral(vector), provider.embeddingModel],
        )
      }
    }
    return 0
  }

  const index: Retrieval["index"] = async (itemIds, options = { embed: true }) => {
    const provider = options.embed ? await embedder() : null
    let unembedded = 0
    for (let at = 0; at < itemIds.length; at += TEXT_BATCH) {
      unembedded += await indexBatch(itemIds.slice(at, at + TEXT_BATCH), provider)
    }
    return unembedded
  }

  /** The query's vector, or `null` without an embedding model or when the provider fails. */
  const queryVector = async (userId: string, text: string) => {
    const provider = await embedder()
    if (provider === null) return null
    try {
      const [vector] = await embed(provider, [text], userId)
      return vector === undefined ? null : vectorLiteral(vector)
    } catch (error) {
      host.log.warn("Embedding a query failed; searching by words only", {
        error: messageOf(error),
      })
      return null
    }
  }

  const byMeaning = async (userId: string, vector: string) =>
    host.db.query<PassageRow>(
      `select c.entity_id, c.chunk, c.text, c.anchor, c.heading from embeddings c
       where c.vector is not null and ${host.items.readableSql(userId, "c.entity_id")}
       order by c.vector <=> $1::halfvec limit ${POOL}`,
      [vector],
    )

  const byWords = async (userId: string, query: string) =>
    host.db.query<PassageRow>(
      `select c.entity_id, c.chunk, c.text, c.anchor, c.heading from embeddings c
       where to_tsvector('simple', c.text) @@ websearch_to_tsquery('simple', $1)
         and ${host.items.readableSql(userId, "c.entity_id")}
       order by ts_rank_cd(to_tsvector('simple', c.text), websearch_to_tsquery('simple', $1)) desc
       limit ${POOL}`,
      [query],
    )

  const search: Retrieval["search"] = async (userId, query, limit) => {
    const vector = await queryVector(userId, query)
    const meaning = vector === null ? [] : await byMeaning(userId, vector)
    const words = await byWords(userId, query)
    const rows = new Map<string, PassageRow>(
      [...meaning, ...words].map((row) => [`${row.entity_id}:${row.chunk}`, row]),
    )
    const keys = fuse([
      meaning.map((row) => `${row.entity_id}:${row.chunk}`),
      words.map((row) => `${row.entity_id}:${row.chunk}`),
    ])
      .slice(0, limit)
      .map(([key]) => key)
    const hits: Array<SearchHit> = []
    for (const key of keys) {
      const row = rows.get(key)
      if (row === undefined) continue
      // Asked again as the person: the item and its title as they may see them now.
      const item = await host.items.get(userId, row.entity_id)
      if (item === null) continue
      // A task is cited by its ref, written plain: it links for whoever may see the task, as
      // `[[ref]]` would only for who holds a role on its project. One whose project the person may
      // not see is cited by its title.
      const ref = item.type === "task" ? (await host.tasks.get(userId, item.id))?.ref : null
      hits.push({
        itemId: item.id,
        type: item.type,
        title: item.title,
        text: row.text,
        cite:
          ref == null
            ? citeOf(
                item.title,
                item.type === "doc" ? row.heading : null,
                item.type === "doc" ? row.anchor : null,
              )
            : ref,
      })
    }
    return hits
  }

  const rank: Retrieval["rank"] = async ({ userId, text, limit }) => {
    // Only for someone AI is there for, with semantic search on.
    const available = await access.availability(userId)
    if (!available.features.semantic_search) return []
    const vector = await queryVector(userId, text)
    if (vector === null) return []
    const rows = await host.db.query<{ entity_id: string; distance: number }>(
      `select c.entity_id, min(c.vector <=> $1::halfvec) as distance from embeddings c
       where c.vector is not null and ${host.items.readableSql(userId, "c.entity_id")}
       group by c.entity_id order by distance limit ${Math.min(Math.max(limit, 1), 200)}`,
      [vector],
    )
    return rows.map((row) => ({ itemId: row.entity_id, score: 1 - Number(row.distance) }))
  }

  const rebuild: Retrieval["rebuild"] = async () => {
    const provider = await embeddingProvider()
    const dimensions = provider?.embeddingDimensions ?? 1536
    await host.db.transaction(async (tx) => {
      await tx.query("delete from embeddings")
      await tx.query(`alter table embeddings alter column vector type halfvec(${dimensions})`)
    })
    let queued = 0
    let after: string | null = null
    for (;;) {
      const page = await host.items.scan({ after, limit: 1000 })
      if (page.length === 0) break
      for (let at = 0; at < page.length; at += TEXT_BATCH) {
        await queue.embed(page.slice(at, at + TEXT_BATCH).map((item) => item.id))
      }
      queued += page.length
      after = page.at(-1)?.id ?? null
    }
    return queued
  }

  return { index, forget, search, rank, rebuild }
}
