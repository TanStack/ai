import { describe, expect, it } from 'vitest'
import {
  OPENAI_CHAT_MODELS,
  OPENAI_MODEL_REASONING,
  openAIModelRejectsSamplingParams,
} from '../src/model-meta'

describe('openAIModelRejectsSamplingParams', () => {
  it('flags o-series and GPT-5 reasoning models', () => {
    for (const model of [
      'o1',
      'o1-pro',
      'o3',
      'o3-mini',
      'o4-mini',
      'gpt-5',
      'gpt-5-mini',
      'gpt-5-pro',
      'gpt-5.1',
      'gpt-5.2',
      'gpt-5.2-pro',
      'gpt-5.5',
      'gpt-5.5-pro',
      'gpt-5.6-sol',
      'gpt-5.6-terra',
      'gpt-5.6-luna',
      'gpt-5.1-codex-mini',
      'gpt-6-astra',
      'gpt-6-luna',
      'gpt-6-sol',
      'gpt-6.1-sol',
      'gpt-6.1-sol-pro',
      'gpt-6.1-terra',
      'gpt-6.1-terra-pro',
    ]) {
      expect(openAIModelRejectsSamplingParams(model), model).toBe(true)
    }
  })

  it('leaves chat-latest and pre-5 chat models alone', () => {
    for (const model of [
      'gpt-5-chat-latest',
      'gpt-5.1-chat-latest',
      'gpt-5.2-chat-latest',
      'gpt-chat-latest',
      'gpt-4.1',
      'gpt-4o',
      'gpt-4o-mini',
      'gpt-3.5-turbo',
    ]) {
      expect(openAIModelRejectsSamplingParams(model), model).toBe(false)
    }
  })

  // The types gate the sampling keys through the reasoning map. A model that
  // the runtime matches only by name must have no sampling keys in its type
  // (see OpenAIChatModelProviderOptionsByName). Add reasoning data to a new
  // model here, or drop the sampling keys from its type and list it.
  it('matches by name only the models whose types have no sampling keys', () => {
    const nameOnly = OPENAI_CHAT_MODELS.filter(
      (model) =>
        openAIModelRejectsSamplingParams(model) &&
        !Object.hasOwn(OPENAI_MODEL_REASONING, model),
    )
    expect(nameOnly).toEqual(['o3-deep-research', 'o4-mini-deep-research'])
  })
})
