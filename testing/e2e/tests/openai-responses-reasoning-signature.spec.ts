import { expect, test } from './fixtures'

/**
 * Responses-compatible services such as Azure OpenAI Responses / Microsoft
 * Foundry can omit `encrypted_content` on `response.output_item.done` and
 * attach it on `response.completed`. The adapter must emit exactly one
 * `REASONING_ENCRYPTED_VALUE` per reasoning message with the full signature
 * and without duplicates when `output_item.done` already carried ciphertext.
 */
test.describe('openai responses reasoning signature', () => {
  for (const scenario of ['late-ciphertext', 'already-encrypted'] as const) {
    test(`emits a single encrypted signature for ${scenario}`, async ({
      request,
    }) => {
      const response = await request.post(
        '/api/openai-responses-reasoning-signature',
        { data: { scenario } },
      )
      expect(response.ok()).toBe(true)

      const result = (await response.json()) as {
        reasoningMessageIds: Array<string>
        encryptedEvents: Array<{ entityId: string; encryptedValue: string }>
        thinkingParts: Array<{ content: string; signature?: string }>
      }

      const expectedSignature = JSON.stringify({
        id: `rs_${scenario}`,
        encrypted_content: `enc_${scenario}`,
      })

      expect(result.reasoningMessageIds).toHaveLength(1)
      expect(result.encryptedEvents).toEqual([
        {
          entityId: result.reasoningMessageIds[0],
          encryptedValue: expectedSignature,
        },
      ])
      expect(result.thinkingParts).toEqual([
        {
          content: 'Evaluating the request.',
          signature: expectedSignature,
        },
      ])
    })
  }
})
