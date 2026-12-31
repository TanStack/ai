import { VERCEL_GATEWAY_VIDEO_DURATIONS } from '../model-meta'
import type {
  VercelGatewayVideoModel,
  VercelGatewayVideoModelDurationByName,
  VercelGatewayVideoModelResolutionByName,
} from '../model-meta'
import type { VercelGatewayRoutingOptions } from '../text/text-provider-options'

/**
 * Model options for Vercel AI Gateway video models. `resolution` takes only
 * the values that `TModel` supports.
 */
export interface VercelGatewayVideoProviderOptions<
  TModel extends VercelGatewayVideoModel = VercelGatewayVideoModel,
> {
  /** Resolution of the video, e.g. `720p`. */
  resolution?: VercelGatewayVideoModelResolutionByName[TModel]
  /** Frames per second, e.g. `24`. */
  fps?: number
  /** Seed for repeatable output. Not all models use it. */
  seed?: number
  /** Make the model generate audio with the video. */
  generateAudio?: boolean
  /** Options for the upstream provider, by provider name, e.g. `{ google: { ... } }`. */
  providerOptions?: Record<string, Record<string, unknown>>
  /** Gateway routing. The adapter sends it as `providerOptions.gateway`. */
  gateway?: VercelGatewayRoutingOptions
}

/** Video model options for each model id. */
export type VercelGatewayVideoModelProviderOptionsByName = {
  [K in VercelGatewayVideoModel]: VercelGatewayVideoProviderOptions<K>
}

/**
 * The clip lengths `model` accepts, for `availableDurations()` and
 * `snapDuration()`. Gives `{ kind: 'none' }` when the catalog lists none.
 */
export function getVideoDurationOptions<TModel extends VercelGatewayVideoModel>(
  model: TModel,
) {
  const durations = VERCEL_GATEWAY_VIDEO_DURATIONS[model]
  if (durations.length === 0) return { kind: 'none' as const }
  // The runtime record is typed `number`. The generated type map holds the
  // same values as literals, and TypeScript cannot link one to the other.
  return {
    kind: 'discrete' as const,
    values: durations as ReadonlyArray<
      NonNullable<VercelGatewayVideoModelDurationByName[TModel]>
    >,
  }
}
