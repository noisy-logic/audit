import { GraphHttpApi } from "@audit/contracts/graph/api"
import { apiCaller } from "../api.ts"

/** Calls the graph's own API (`GraphHttpApi`). */
export const callGraphApi = apiCaller(GraphHttpApi)
