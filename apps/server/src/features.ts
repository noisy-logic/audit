/**
 * The built-in features this server runs: the graph and the assistant. Each registers
 * itself in one place (its `feature.ts`, as a component's manifest and `register` would), with its
 * adapters, API and routes listed here. Nothing else outside the features' own folders names them
 * (the dependency-rule test); core asks the registries they fill. A feature that becomes a
 * component leaves this list.
 */
import { type AssistantRequirements, assistantFeature } from "@audit/application/ai/feature"
import type { AiModels } from "@audit/application/ai/models"
import type { AiProviderGateway } from "@audit/application/ai/ports"
import type { Adoption } from "@audit/application/components/adoption"
import { type Feature, featureJobDefinitions, featureLayer } from "@audit/application/features"
import { graphFeature } from "@audit/application/graph/feature"
import type { GraphReads } from "@audit/application/graph/ports"
import { AiRpcs } from "@audit/contracts/ai/rpc"
import { AuditApi } from "@audit/contracts/api"
import { AiHttpApi } from "@audit/contracts/ai/api"
import { GraphHttpApi } from "@audit/contracts/graph/api"
import { AssistantStoresLive, assistantModelsLive } from "@audit/infrastructure/ai/live"
import { GraphReadsLive } from "@audit/infrastructure/persistence/graph"
import { Layer } from "effect"
import { OpenApi } from "effect/http-api"
import { type AssistantServices, assistantApi } from "./presentation/http/api/ai.ts"
import { graphApi } from "./presentation/http/api/graph.ts"
import type { FeatureHttp } from "./presentation/http/app.ts"
import { AiRpcLive } from "./presentation/realtime/ai-rpc.ts"

/** The features' declarations, for what is read before anything runs (jobs, operator commands). */
export const features: ReadonlyArray<{ readonly feature: Feature<never> }> = [
  { feature: graphFeature as Feature<never> },
  { feature: assistantFeature as Feature<never> },
]

/** The queues the features' jobs need, made at start with core's. */
export const featureJobs = featureJobDefinitions(features.map(({ feature }) => feature))

/**
 * Every feature registered, with its adapters. `assistantModels` replaces the assistant's provider
 * models and connection checks (tests: no request leaves the process).
 */
export const makeFeaturesLayer = <E, R>(
  assistantModels: Layer.Layer<AiModels | AiProviderGateway, E, R>,
) =>
  Layer.mergeAll(
    featureLayer(graphFeature).pipe(Layer.provideMerge(GraphReadsLive)),
    // Its tools act on the graph: its adapters too (the same instances).
    featureLayer(assistantFeature).pipe(
      Layer.provideMerge(Layer.mergeAll(AssistantStoresLive, assistantModels, GraphReadsLive)),
    ),
  )

/** The features with their live adapters, the assistant's over the server's outbound client. */
export const featuresLayer = makeFeaturesLayer(assistantModelsLive)

/** The features' own services, which `makeFeaturesLayer` provides. */
export type FeaturePorts = AssistantRequirements

/** What the features' handlers need: core's services and the features'. */
export type FeatureServices = AssistantServices | GraphReads

/** The features' APIs and public routes, and the document of everything served under `/api`. */
export const featureHttp: FeatureHttp<FeatureServices> = {
  apis: [graphApi, assistantApi],
  routes: [],
  openApi: OpenApi.fromApi(AuditApi.addHttpApi(GraphHttpApi).addHttpApi(AiHttpApi)),
}

/** The features' RPCs and their handlers, served with realtime over `/rpc`. */
export const featureRpcs = { group: AiRpcs, handlers: AiRpcLive }

/**
 * Features whose data their bundled component takes over at start (`adoptBundledComponents`), once
 * the core migration moved their tables.
 */
export const adoptions: ReadonlyArray<Adoption> = [
  {
    // Calendar: the core migration moved its tables, the feed tokens and the queued reminders.
    // It starts enabled where it was in use: any event, a calendar outside a project (a person's
    // or a team's) or a feed address. Project calendars alone are what every project got.
    componentId: "calendar",
    baseline: ["0001_calendar.sql"],
    enabled: `select exists (select 1 from component_calendar.events)
      or exists (select 1 from component_calendar.calendars where project_id is null)
      or exists (select 1 from component_calendar.feed_tokens) as enabled`,
  },
]
