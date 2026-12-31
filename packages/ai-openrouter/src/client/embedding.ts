import { createCaller, readJSON } from './http'
import { remap } from './remap'
import {
  OBJECTS,
  EmbeddingRequest,
  EmbeddingResponse,
} from './tables/embedding'
import type { OpenRouterClientOptions } from './http'
import type { OpenRouterClient } from './types'
import type { CreateEmbeddingsResponse } from '@openrouter/sdk/models/operations'

/** The SDK embeddings.generate operation over the shared fetch transport. */
export function createOpenRouterEmbeddingClient(
  config: OpenRouterClientOptions,
) {
  const call = createCaller(config)
  const client: Pick<OpenRouterClient, 'embeddings'> = {
    embeddings: {
      async generate(request, requestOptions) {
        const exchange = await call(
          {
            method: 'POST',
            path: 'embeddings',
            body: JSON.stringify(
              remap(request.requestBody, EmbeddingRequest, OBJECTS),
            ),
            accept: 'application/json;q=1, text/event-stream;q=0',
            headers: request,
            okStatus: 200,
            okTypes: ['application/json', 'text/event-stream'],
            errorStatuses: [400, 401, 402, 404, 429, 500, 502, 503, 524, 529],
          },
          requestOptions,
        )
        const isText = exchange.response.headers
          .get('content-type')
          ?.includes('text/event-stream')
        // The wire JSON goes through the SDK rename tables.
        return (
          isText
            ? await exchange.response.text()
            : await readJSON(exchange, EmbeddingResponse, OBJECTS)
        ) as CreateEmbeddingsResponse
      },
    },
  }
  return client
}
