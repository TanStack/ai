import { describe, expect, it } from 'vitest'
import {
  firstSentence,
  renderLazyCatalogEntry,
  searchLazyTools,
} from '../src/index'

describe('firstSentence', () => {
  it('returns the first sentence ending in a period', () => {
    expect(firstSentence('Hello world. Second sentence.')).toBe('Hello world.')
  })
  it('handles ! and ?', () => {
    expect(firstSentence('Is this it? More text.')).toBe('Is this it?')
  })
  it('returns the whole string when there is no terminator', () => {
    expect(firstSentence('No period here')).toBe('No period here')
  })
  it('trims surrounding whitespace', () => {
    expect(firstSentence('  Padded.  Rest. ')).toBe('Padded.')
  })
  it('returns empty string for empty/whitespace input', () => {
    expect(firstSentence('   ')).toBe('')
  })
})

describe('renderLazyCatalogEntry', () => {
  it("returns the bare name when includeDescription is 'none'", () => {
    expect(
      renderLazyCatalogEntry(
        'fetchWeather',
        'Gets weather. Returns temp.',
        'none',
      ),
    ).toBe('fetchWeather')
  })
  it("defaults to 'none' when includeDescription is omitted", () => {
    expect(renderLazyCatalogEntry('fetchWeather', 'Gets weather.')).toBe(
      'fetchWeather',
    )
  })
  it("appends the first sentence for 'first-sentence'", () => {
    expect(
      renderLazyCatalogEntry(
        'fetchWeather',
        'Gets weather. Returns temp.',
        'first-sentence',
      ),
    ).toBe('fetchWeather — Gets weather.')
  })
  it("appends the full description for 'full'", () => {
    expect(
      renderLazyCatalogEntry(
        'fetchWeather',
        'Gets weather. Returns temp.',
        'full',
      ),
    ).toBe('fetchWeather — Gets weather. Returns temp.')
  })
  it('returns the bare name when description is empty even for full', () => {
    expect(renderLazyCatalogEntry('fetchWeather', '', 'full')).toBe(
      'fetchWeather',
    )
  })
})

describe('searchLazyTools', () => {
  const tools = [
    { name: 'search_inventory', description: 'Search the guitar inventory.' },
    { name: 'checkStock', description: 'Check stock level for a guitar.' },
    { name: 'send_email', description: 'Send an email.' },
  ]

  it('ranks a rare word above words that most tools have', () => {
    const reports = Array.from({ length: 11 }, (_, index) => ({
      name: `report_${index}`,
      description: 'Get the current report.',
    }))
    const names = searchLazyTools(
      [...reports, { name: 'weather', description: 'Show the forecast.' }],
      'get the current forecast',
    ).map((tool) => tool.name)
    expect(names[0]).toBe('weather')
  })
  it('ranks a word in the name above the same word in the description', () => {
    expect(
      searchLazyTools(
        [
          { name: 'archive', description: 'Move an invoice away.' },
          { name: 'create_invoice', description: 'Bill a customer.' },
        ],
        'invoice',
      ).map((tool) => tool.name),
    ).toEqual(['create_invoice', 'archive'])
  })
  it('matches singular and plural words', () => {
    const catalog = [
      { name: 'get_repository', description: 'Read one.' },
      { name: 'list_movies', description: 'Show all films.' },
      { name: 'list_branches', description: 'Show where work goes on.' },
      { name: 'order_status', description: 'Show where it is.' },
      { name: 'latest_news', description: 'Show the headlines.' },
      { name: 'build_ios_app', description: 'Pack it for the store.' },
      { name: 'create_file', description: 'Make a new file.' },
    ]
    const find = (query: string) =>
      searchLazyTools(catalog, query).map((tool) => tool.name)
    expect(find('repositories')).toEqual(['get_repository'])
    expect(find('movie')).toEqual(['list_movies'])
    expect(find('branch')).toEqual(['list_branches'])
    expect(find('statuses')).toEqual(['order_status'])
    expect(find('news')).toEqual(['latest_news'])
    expect(find('ios')).toEqual(['build_ios_app'])
    expect(find('io')).toEqual([])
  })
  it('ranks tools by how many query words they match', () => {
    expect(
      searchLazyTools(tools, 'check guitar stock').map((t) => t.name),
    ).toEqual(['checkStock', 'search_inventory'])
  })
  it('splits names at underscores and camelCase', () => {
    expect(searchLazyTools(tools, 'email').map((t) => t.name)).toEqual([
      'send_email',
    ])
    expect(searchLazyTools(tools, 'STOCK').map((t) => t.name)).toEqual([
      'checkStock',
    ])
  })
  it('returns nothing when no word matches', () => {
    expect(searchLazyTools(tools, 'weather')).toEqual([])
  })
  it('returns at most `limit` tools', () => {
    expect(searchLazyTools(tools, 'guitar', 1)).toHaveLength(1)
  })
  it('matches a camelCase or underscored name when the description does not', () => {
    expect(
      searchLazyTools(
        [{ name: 'checkStock', description: 'See what is on hand.' }],
        'stock',
      ).map((tool) => tool.name),
    ).toEqual(['checkStock'])
    expect(
      searchLazyTools(
        [{ name: 'send_email', description: 'Write to a person.' }],
        'email',
      ).map((tool) => tool.name),
    ).toEqual(['send_email'])
    expect(
      searchLazyTools(
        [{ name: 'send_email', description: 'Write to a person.' }],
        'mail',
      ),
    ).toEqual([])
  })
  it('does not let common words fill the top 10', () => {
    const decoys = Array.from({ length: 11 }, (_, index) => ({
      name: `helper_${index}`,
      description: 'A tool to fetch data.',
    }))
    const names = searchLazyTools(
      [...decoys, { name: 'check_stock', description: 'Check stock level.' }],
      'tool to check stock',
    ).map((tool) => tool.name)
    expect(names).toEqual(['check_stock'])
  })
  it('returns at most 10 tools by default, best match first', () => {
    const guitars = Array.from({ length: 12 }, (_, index) => ({
      name: `guitar_${index}`,
      description: 'A guitar in the shop.',
    }))
    const ranked = searchLazyTools(
      [
        ...guitars,
        {
          name: 'check_stock',
          description: 'Check stock level for a guitar.',
        },
      ],
      'guitar stock level',
    )
    expect(ranked).toHaveLength(10)
    expect(ranked[0]?.name).toBe('check_stock')
  })
  it('matches Unicode letters in a query and description', () => {
    expect(
      searchLazyTools(
        [{ name: 'weather', description: 'Прогноз погоды' }],
        'погоды',
      ).map((t) => t.name),
    ).toEqual(['weather'])
  })
})
