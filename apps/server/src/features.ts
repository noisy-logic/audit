/**
 * The built-in features this server runs: calendar, the graph and the assistant. Each registers
 * itself in one place (its `feature.ts`, as a component's manifest and `register` would), with its
 * adapters, API and routes listed here. Nothing else outside the features' own folders names them
 * (the dependency-rule test); core asks the registries they fill. A feature that becomes a
 * component leaves this list.
 */
import { type AssistantRequirements, assistantFeature } from "@audit/application/ai/feature"
import type { AiModels } from "@audit/application/ai/models"
import type { AiProviderGateway } from "@audit/application/ai/ports"
import { calendarFeature } from "@audit/application/calendar/feature"
import type { Adoption } from "@audit/application/components/adoption"
import { type Feature, featureJobDefinitions, featureLayer } from "@audit/application/features"
import { graphFeature } from "@audit/application/graph/feature"
import type { GraphReads } from "@audit/application/graph/ports"
import { AiRpcs } from "@audit/contracts/ai/rpc"
import { AuditApi } from "@audit/contracts/api"
import { AiHttpApi } from "@audit/contracts/ai/api"
import { CalendarHttpApi } from "@audit/contracts/calendar/api"
import { GraphHttpApi } from "@audit/contracts/graph/api"
import { AssistantStoresLive, assistantModelsLive } from "@audit/infrastructure/ai/live"
import { CalendarLive } from "@audit/infrastructure/persistence/calendar"
import { GraphReadsLive } from "@audit/infrastructure/persistence/graph"
import { Layer } from "effect"
import { OpenApi } from "effect/http-api"
import { type AssistantServices, assistantApi } from "./presentation/http/api/ai.ts"
import { type CalendarServices, calendarApi } from "./presentation/http/api/calendar.ts"
import { graphApi } from "./presentation/http/api/graph.ts"
import type { FeatureHttp } from "./presentation/http/app.ts"
import { icalRoutes } from "./presentation/http/routes/ical.ts"
import { AiRpcLive } from "./presentation/realtime/ai-rpc.ts"

/** The features' declarations, for what is read before anything runs (jobs, operator commands). */
export const features: ReadonlyArray<{ readonly feature: Feature<never> }> = [
  { feature: calendarFeature as Feature<never> },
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
    featureLayer(calendarFeature).pipe(Layer.provideMerge(CalendarLive)),
    featureLayer(graphFeature).pipe(Layer.provideMerge(GraphReadsLive)),
    // Its tools act on calendar and the graph: their adapters too (the same instances).
    featureLayer(assistantFeature).pipe(
      Layer.provideMerge(
        Layer.mergeAll(AssistantStoresLive, assistantModels, CalendarLive, GraphReadsLive),
      ),
    ),
  )

/** The features with their live adapters, the assistant's over the server's outbound client. */
export const featuresLayer = makeFeaturesLayer(assistantModelsLive)

/** The features' own services, which `makeFeaturesLayer` provides. */
export type FeaturePorts = AssistantRequirements

/** What the features' handlers need: core's services and the features'. */
export type FeatureServices = CalendarServices | AssistantServices | GraphReads

/** The features' APIs and public routes, and the document of everything served under `/api`. */
export const featureHttp: FeatureHttp<FeatureServices> = {
  apis: [calendarApi, graphApi, assistantApi],
  // An old feed address stays where subscribed calendars expect it.
  routes: [icalRoutes],
  openApi: OpenApi.fromApi(
    AuditApi.addHttpApi(CalendarHttpApi).addHttpApi(GraphHttpApi).addHttpApi(AiHttpApi),
  ),
}

/** The features' RPCs and their handlers, served with realtime over `/rpc`. */
export const featureRpcs = { group: AiRpcs, handlers: AiRpcLive }

/**
 * Features whose data their bundled component takes over at start (`adoptBundledComponents`), once
 * the core migration moved their tables. None yet: each feature's move adds its entry.
 */
export const adoptions: ReadonlyArray<Adoption> = []
