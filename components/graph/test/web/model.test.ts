import { describe, expect, test } from "bun:test"
import type { Graph } from "../../src/graph.ts"
import { layoutMatrices } from "../../src/web/layout-protocol.ts"
import {
  findNodes,
  linkedOnly,
  neighbourIds,
  nodeDegrees,
  nodeHref,
  orderTypes,
  rankNodes,
} from "../../src/web/model.ts"
import { nextAlongLinks } from "../../src/web/nav.ts"
import {
  graphParams,
  parseGraphSearch,
  searchOfLayout,
  writeGraphSearch,
} from "../../src/web/search.ts"

const GRAPH: Graph = {
  nodes: [
    { id: "a", type: "doc", title: "Plan", href: "/docs/a" },
    { id: "b", type: "doc", title: "Café notes", href: "/docs/b" },
    { id: "c", type: "task", title: "Ship the plan", href: "/p/eng/t/3" },
    { id: "tag:area/ops", type: "tag", title: "area/ops" },
    { id: "d", type: "calendar:event", title: "Review", href: null },
  ],
  edges: [
    { source: "a", target: "b", kind: "wikilink" },
    { source: "c", target: "a", kind: "mention" },
    { source: "c", target: "a", kind: "wikilink" },
    { source: "a", target: "tag:area/ops", kind: "tag" },
  ],
  truncated: false,
}

describe("the graph's model", () => {
  test("the most linked come first, then by title", () => {
    const ranked = rankNodes(GRAPH, nodeDegrees(GRAPH)).map((node) => node.id)
    expect(ranked).toEqual(["a", "c", "tag:area/ops", "b", "d"])
  })

  test("neighbours count each other node once, either way along a link", () => {
    const near = neighbourIds(GRAPH)
    expect([...(near.get("a") ?? [])].toSorted()).toEqual(["b", "c", "tag:area/ops"])
    expect([...(near.get("c") ?? [])]).toEqual(["a"])
    expect(near.get("d")).toBeUndefined()
  })

  test("a search finds titles starting with it first, ignores case and accents", () => {
    const ranked = rankNodes(GRAPH, nodeDegrees(GRAPH))
    expect(findNodes(ranked, "PLAN").map((node) => node.id)).toEqual(["a", "c"])
    expect(findNodes(ranked, "cafe").map((node) => node.id)).toEqual(["b"])
    expect(findNodes(ranked, "  ")).toEqual([])
  })

  test("hiding unlinked items drops a node linked only to itself, with its loop", () => {
    const looped: Graph = {
      ...GRAPH,
      edges: [...GRAPH.edges, { source: "d", target: "d", kind: "wikilink" }],
    }
    const shown = linkedOnly(looped)
    expect(shown.nodes.map((node) => node.id)).toEqual(["a", "b", "c", "tag:area/ops"])
    expect(shown.edges).toEqual(GRAPH.edges)
  })

  test("tags open at the tags page; nodes without a page open nowhere", () => {
    expect(nodeHref(GRAPH.nodes[3]!)).toBe("/tags?tag=area%2Fops")
    expect(nodeHref(GRAPH.nodes[0]!)).toBe("/docs/a")
    expect(nodeHref(GRAPH.nodes[4]!)).toBeNull()
  })

  test("the legend lists core's types in their order and components' after", () => {
    expect(orderTypes(["calendar:event", "tag", "task", "doc", "doc"])).toEqual([
      "doc",
      "task",
      "tag",
      "calendar:event",
    ])
  })
})

describe("the graph's address", () => {
  test("reads its filters and drops what the server would refuse", () => {
    const search = parseGraphSearch(
      new URLSearchParams("types=doc,tag&tag=%23area&folder=nope&days=30&limit=9999&view=list"),
    )
    expect(search).toMatchObject({
      types: ["doc", "tag"],
      tag: "area",
      folder: undefined,
      days: 30,
      limit: 2000,
      view: "list",
    })
    expect(parseGraphSearch(new URLSearchParams("types=")).types).toEqual([])
    expect(parseGraphSearch(new URLSearchParams("")).types).toBeUndefined()
  })

  test("writes a change, dropping defaults, and a number of days replaces a range", () => {
    const next = writeGraphSearch(new URLSearchParams("from=2099-01-01&to=2099-02-01&q=x"), {
      days: 7,
      view: "graph",
      types: [],
    })
    expect(next.toString()).toBe("q=x&days=7&types=")
  })

  test("asks the server for the days changed up to today, inclusive", () => {
    const params = graphParams(
      parseGraphSearch(new URLSearchParams("days=7&limit=5000")),
      "p1",
      new Date("2099-03-10T15:00:00Z"),
    )
    expect(params).toMatchObject({ projectId: "p1", from: "2099-03-04", limit: "5000" })
    expect(params["to"]).toBeUndefined()
  })

  test("a chosen layout brings its filters and keeps the view and the search", () => {
    const next = searchOfLayout(new URLSearchParams("view=list&q=plan&tag=old"), "L1", {
      types: "doc",
    })
    expect(next.toString()).toBe("view=list&q=plan&types=doc&layout=L1")
  })
})

describe("walking along links", () => {
  const from = { id: "a", x: 0, y: 0 }
  const everyone = [
    from,
    { id: "near-right", x: 50, y: 40 },
    { id: "stranger-right", x: 20, y: 0 },
    { id: "left", x: -30, y: 0 },
  ]
  test("goes to the neighbour that way, not to a closer node it is not linked to", () => {
    const neighbours = [everyone[1]!, everyone[3]!]
    expect(nextAlongLinks(from, neighbours, () => everyone, "right")).toBe("near-right")
    expect(nextAlongLinks(from, neighbours, () => everyone, "left")).toBe("left")
  })
  test("without a neighbour that way, steps to the nearest node in that direction", () => {
    expect(nextAlongLinks(from, [everyone[3]!], () => everyone, "right")).toBe("stranger-right")
  })
})

describe("the layout's matrices", () => {
  test("each link once, loops left out, mass one more than the links, pins kept", () => {
    const { nodes, edges } = layoutMatrices({
      count: 3,
      positions: new Float32Array([0, 0, 1, 1, 2, 2]),
      edges: Int32Array.from([0, 1, 1, 0, 2, 2, 1, 2]),
      fixed: Uint8Array.from([0, 1, 0]),
    })
    expect(edges.length / 3).toBe(2)
    expect([nodes[6], nodes[16], nodes[26]]).toEqual([2, 3, 2])
    expect(nodes[19]).toBe(1)
  })
})
