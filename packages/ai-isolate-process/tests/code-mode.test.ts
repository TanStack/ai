import { toolDefinition } from '@tanstack/ai'
import { createCodeMode } from '@tanstack/ai-code-mode'
import { afterAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createProcessIsolateDriver } from '../src/index'

// The whole path a user takes: tools, createCodeMode, the driver, and a TypeScript program from the model.

const driver = createProcessIsolateDriver()
afterAll(() => driver.close())

const calls: Array<{ city: string }> = []
const getWeather = toolDefinition({
  name: 'getWeather',
  description: 'Get the weather for a city',
  inputSchema: z.object({ city: z.string() }),
  outputSchema: z.object({ city: z.string(), temperature: z.number() }),
}).server(async ({ city }) => {
  calls.push({ city })
  return { city, temperature: city === 'Oslo' ? 3 : 21 }
})

const { tool, systemPrompt } = createCodeMode({
  driver,
  tools: [getWeather],
  timeout: 5000,
})

describe('createCodeMode with the process driver', () => {
  it('lists the tool to the model', () => {
    expect(systemPrompt).toContain('external_getWeather')
  })

  it('runs TypeScript that calls a tool from the host process', async () => {
    const result = await tool.execute!({
      typescriptCode: `
        const cities: Array<string> = ['Oslo', 'Rome']
        const reports = await Promise.all(cities.map((city) => external_getWeather({ city })))
        console.log('fetched', reports.length)
        return reports.map((report) => report.city + ': ' + report.temperature)
      `,
    })
    expect(result).toMatchObject({
      success: true,
      result: ['Oslo: 3', 'Rome: 21'],
      logs: ['fetched 2'],
    })
    expect(calls.map((call) => call.city).sort()).toEqual(['Oslo', 'Rome'])
  })

  it('returns a timeout as a result the model can read', async () => {
    const result = await tool.execute!({ typescriptCode: `while (true) {}` })
    expect(result).toMatchObject({
      success: false,
      error: { name: 'TimeoutError' },
    })
  }, 20_000)
})
