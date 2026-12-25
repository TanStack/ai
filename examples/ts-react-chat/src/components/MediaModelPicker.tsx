import type { ImageModel, VideoModel } from '@/lib/models'

const providers = {
  fal: 'fal.ai',
  openai: 'OpenAI',
  xai: 'xAI',
  gemini: 'Gemini',
  byteplus: 'BytePlus',
  openrouter: 'OpenRouter',
  pixelrouter: 'Pixel Router',
}

export function MediaModelPicker({
  models,
  value,
  onChange,
  disabled,
}: {
  models: ReadonlyArray<ImageModel | VideoModel>
  value: string
  onChange: (id: string) => void
  disabled: boolean
}) {
  const current = models.find((model) => model.id === value)
  return (
    <fieldset disabled={disabled}>
      <legend className="text-sm text-gray-400 mb-2">Provider</legend>
      <div className="flex flex-wrap gap-2 mb-4">
        {Object.entries(providers).map(([id, label]) => {
          const first = models.find((model) => model.provider === id)
          if (!first) return null
          return (
            <button
              type="button"
              key={id}
              aria-pressed={current?.provider === id}
              onClick={() => onChange(first.id)}
              className="rounded-lg px-3 py-2 text-sm text-gray-300 bg-gray-700 hover:bg-gray-600 aria-pressed:bg-orange-400 aria-pressed:text-gray-950"
            >
              {label}
            </button>
          )
        })}
      </div>
      <label className="text-sm text-gray-300">
        Model
        <select
          className="mt-2 block w-full rounded-lg bg-gray-800 border border-gray-700 p-3 text-white"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          {models
            .filter((model) => !current || model.provider === current.provider)
            .map((model) => (
              <option key={model.id} value={model.id}>
                {model.name}
              </option>
            ))}
          <option value="all">
            Compare {models.filter((m) => m.provider !== 'pixelrouter').length}{' '}
            models (excludes Pixel Router)
          </option>
        </select>
      </label>
    </fieldset>
  )
}
