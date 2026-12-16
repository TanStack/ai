import type { VercelGatewayRoutingOptions } from '../text/text-provider-options'

export function mapGatewayModelOptions(
  modelOptions:
    | (Record<string, unknown> & { gateway?: VercelGatewayRoutingOptions })
    | undefined,
): Record<string, unknown> {
  if (!modelOptions) return {}
  const { gateway, ...rest } = modelOptions
  if (gateway === undefined) return rest
  return {
    ...rest,
    providerOptions: { gateway },
  }
}

/**
 * Build the gateway `providerOptions` for the `/v4/ai/*` model routes. Keeps
 * the provider namespaces and adds `gateway` routing when it is set.
 */
export function mergeGatewayProviderOptions(
  modelOptions:
    | {
        providerOptions?: Record<string, Record<string, unknown>>
        gateway?: VercelGatewayRoutingOptions
      }
    | undefined,
) {
  const gateway = modelOptions?.gateway
  if (!gateway) return modelOptions?.providerOptions
  return { ...modelOptions.providerOptions, gateway }
}
