import { NodeHttpHandler } from '@smithy/node-http-handler'
import { BedrockConverseTextAdapter } from '@tanstack/ai-bedrock'
import { bedrockRecordingKey } from './llmock-server'
import type {
  BedrockConverseModels,
  ResolvedBedrockAuth,
} from '@tanstack/ai-bedrock'

export const CONVERSE_MODEL = 'us.anthropic.claude-haiku-4-5-20251001-v1:0'

// The AWS SDK defaults to HTTP/2 for streaming. aimock speaks HTTP/1.1.
// Keep the SDK's request building and binary event-stream decoder in the test.
class Http1ConverseAdapter extends BedrockConverseTextAdapter<BedrockConverseModels> {
  protected override buildClientConfig(
    resolved: ResolvedBedrockAuth,
    region: string,
    endpoint: string | undefined,
  ) {
    return {
      ...super.buildClientConfig(resolved, region, endpoint),
      requestHandler: new NodeHttpHandler(),
    }
  }
}

export function createMockConverse(
  baseURL: string,
  defaultHeaders?: Record<string, string>,
  model: BedrockConverseModels = CONVERSE_MODEL,
) {
  return new Http1ConverseAdapter(
    {
      apiKey: bedrockRecordingKey(baseURL) ?? 'sk-e2e-test-dummy-key',
      baseURL,
      region: 'us-east-1',
      defaultHeaders,
    },
    model,
  )
}
