import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import {
  Box,
  Clapperboard,
  Film,
  Globe,
  ImageIcon,
  Loader2,
  Radio,
  Sparkles,
  Banana,
} from 'lucide-react'
import ImageGenerator from '@/components/ImageGenerator'
import LiveVideoStudio from '@/components/LiveVideoStudio'
import Model3dGenerator from '@/components/Model3dGenerator'
import NanoBanana3Studio from '@/components/NanoBanana3Studio'
import OmniStudio from '@/components/OmniStudio'
import SeedanceStudio from '@/components/SeedanceStudio'
import VideoGenerator from '@/components/VideoGenerator'
import WorldStudio from '@/components/WorldStudio'
import { createPixelRouterRequest } from '@/lib/pixelrouter-request'
import { getSeedanceCapabilitiesFn } from '@/lib/server-functions'
import type { SeedanceCapability } from '@/lib/seedance'

type Tab =
  | 'nb3'
  | 'image'
  | 'video'
  | 'live'
  | 'world'
  | 'omni'
  | 'seedance'
  | '3d'

function VisualPage() {
  // The panels unmount on tab changes. Keep each pending intent on this page.
  const [imageRequest] = useState(createPixelRouterRequest)
  const [videoRequest] = useState(createPixelRouterRequest)
  const [activeTab, setActiveTab] = useState<Tab>('nb3')
  const [lastGeneratedImage, setLastGeneratedImage] = useState<string | null>(
    null,
  )
  const [seedanceCapabilities, setSeedanceCapabilities] =
    useState<Array<SeedanceCapability> | null>(null)
  const [seedanceError, setSeedanceError] = useState<string | null>(null)

  useEffect(() => {
    if (activeTab !== 'seedance' || seedanceCapabilities !== null) return
    void getSeedanceCapabilitiesFn()
      .then(setSeedanceCapabilities)
      .catch((error: unknown) => {
        setSeedanceError(error instanceof Error ? error.message : String(error))
      })
  }, [activeTab, seedanceCapabilities])

  return (
    <div className="min-h-[calc(100vh-72px)] bg-gray-900 p-6">
      <div className="max-w-3xl mx-auto">
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-white mb-2">
            Visual Content Generator
          </h1>
          <p className="text-gray-400">
            Generate images, videos, live streams, worlds, and 3D models using
            AI models
          </p>
        </div>

        <div className="flex flex-wrap gap-2 mb-6">
          <button
            type="button"
            aria-pressed={activeTab === 'nb3'}
            onClick={() => setActiveTab('nb3')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
              activeTab === 'nb3'
                ? 'bg-yellow-500 text-gray-900'
                : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
            }`}
          >
            <Banana className="w-5 h-5" aria-hidden="true" />
            Nano Banana 3
          </button>
          <button
            type="button"
            aria-pressed={activeTab === 'image'}
            onClick={() => setActiveTab('image')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
              activeTab === 'image'
                ? 'bg-purple-600 text-white'
                : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
            }`}
          >
            <ImageIcon className="w-5 h-5" />
            Image
          </button>
          <button
            type="button"
            aria-pressed={activeTab === 'video'}
            onClick={() => setActiveTab('video')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
              activeTab === 'video'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
            }`}
          >
            <Film className="w-5 h-5" />
            Video
          </button>
          <button
            type="button"
            aria-pressed={activeTab === 'live'}
            onClick={() => setActiveTab('live')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
              activeTab === 'live'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
            }`}
          >
            <Radio className="w-5 h-5" />
            Live
          </button>
          <button
            type="button"
            aria-pressed={activeTab === 'world'}
            onClick={() => setActiveTab('world')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
              activeTab === 'world'
                ? 'bg-purple-600 text-white'
                : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
            }`}
          >
            <Globe className="w-5 h-5" />
            World
          </button>
          <button
            type="button"
            aria-pressed={activeTab === 'omni'}
            onClick={() => setActiveTab('omni')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
              activeTab === 'omni'
                ? 'bg-purple-600 text-white'
                : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
            }`}
          >
            <Sparkles className="w-5 h-5" />
            Omni
          </button>
          <button
            type="button"
            aria-pressed={activeTab === 'seedance'}
            onClick={() => setActiveTab('seedance')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
              activeTab === 'seedance'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
            }`}
          >
            <Clapperboard className="w-5 h-5" />
            Seedance
          </button>
          <button
            type="button"
            aria-pressed={activeTab === '3d'}
            onClick={() => setActiveTab('3d')}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
              activeTab === '3d'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
            }`}
          >
            <Box className="w-5 h-5" aria-hidden="true" />
            3D
          </button>
        </div>

        <div className="bg-gray-800/50 border border-gray-700 rounded-xl p-6">
          {activeTab === 'nb3' ? (
            <NanoBanana3Studio />
          ) : activeTab === 'image' ? (
            <ImageGenerator
              pixelRouterRequest={imageRequest}
              onImageGenerated={setLastGeneratedImage}
            />
          ) : activeTab === 'video' ? (
            <VideoGenerator
              pixelRouterRequest={videoRequest}
              initialImageUrl={lastGeneratedImage}
            />
          ) : activeTab === 'live' ? (
            <LiveVideoStudio />
          ) : activeTab === 'world' ? (
            <WorldStudio />
          ) : activeTab === 'omni' ? (
            <OmniStudio />
          ) : activeTab === '3d' ? (
            <Model3dGenerator />
          ) : seedanceError !== null ? (
            <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-lg">
              <p className="text-red-400 text-sm">
                Could not read the Seedance capability table: {seedanceError}
              </p>
            </div>
          ) : seedanceCapabilities === null ? (
            <p className="flex items-center gap-2 text-sm text-gray-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading Seedance models…
            </p>
          ) : (
            <SeedanceStudio capabilities={seedanceCapabilities} />
          )}
        </div>
      </div>
    </div>
  )
}

export const Route = createFileRoute('/')({
  component: VisualPage,
})
