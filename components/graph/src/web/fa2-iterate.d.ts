/** One ForceAtlas2 step over its node and edge matrices (`graphology-layout-forceatlas2`). */
declare module "graphology-layout-forceatlas2/iterate.js" {
  const iterate: (
    settings: Readonly<Record<string, number | boolean>>,
    nodes: Float32Array,
    edges: Float32Array,
  ) => void
  export default iterate
}
