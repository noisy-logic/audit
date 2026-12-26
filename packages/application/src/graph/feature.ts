import { defineFeature } from "../features.ts"
import type { GraphReads } from "./ports.ts"

/**
 * The graph as a built-in feature: it reads core's references, tags and entities through its own
 * port and contributes nothing core asks for; it is registered for its routes and its port.
 */
export const graphFeature = defineFeature<GraphReads>({ id: "graph" })
