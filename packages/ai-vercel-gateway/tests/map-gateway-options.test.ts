import { describe, expect, it } from 'vitest'
import {
  mapGatewayModelOptions,
  mergeGatewayProviderOptions,
} from '../src/utils/map-gateway-options'

describe('mapGatewayModelOptions', () => {
  it('moves gateway onto providerOptions.gateway and keeps sampling fields', () => {
    expect(
      mapGatewayModelOptions({
        temperature: 0.2,
        gateway: { order: ['anthropic'], models: ['openai/gpt-5.5'] },
      }),
    ).toEqual({
      temperature: 0.2,
      providerOptions: {
        gateway: { order: ['anthropic'], models: ['openai/gpt-5.5'] },
      },
    })
  })

  it('does not emit providerOptions when gateway is absent', () => {
    expect(mapGatewayModelOptions({ temperature: 0.1 })).toEqual({
      temperature: 0.1,
    })
  })

  it('returns an empty object for undefined input', () => {
    expect(mapGatewayModelOptions(undefined)).toEqual({})
  })
})

describe('mergeGatewayProviderOptions', () => {
  it('adds gateway next to the provider namespaces', () => {
    expect(
      mergeGatewayProviderOptions({
        providerOptions: { openai: { style: 'calm' } },
        gateway: { order: ['openai'] },
      }),
    ).toEqual({ openai: { style: 'calm' }, gateway: { order: ['openai'] } })
  })

  it('sends gateway alone when there are no provider namespaces', () => {
    expect(
      mergeGatewayProviderOptions({ gateway: { only: ['cohere'] } }),
    ).toEqual({ gateway: { only: ['cohere'] } })
  })

  it('keeps providerOptions as is when gateway is absent', () => {
    expect(
      mergeGatewayProviderOptions({
        providerOptions: { google: { personGeneration: 'allow_adult' } },
      }),
    ).toEqual({ google: { personGeneration: 'allow_adult' } })
  })

  it('returns undefined when there are no model options', () => {
    expect(mergeGatewayProviderOptions(undefined)).toBeUndefined()
  })
})
