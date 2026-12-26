import { lazy, Suspense, useEffect, useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'
import { Loader2 } from 'lucide-react'
import { useByok } from '@tanstack/ai-react'
import { ByokKeyDialog } from '@/components/ByokKeyDialog'
import { byok, getEnvKeyStatus } from '@/lib/byok'
import { createPixelRouterRequest } from '@/lib/pixelrouter-request'
import ImageGenerator from '@/components/ImageGenerator'
import { getSeedanceCapabilitiesFn } from '@/lib/server-functions'
import type { SeedanceCapability } from '@/lib/seedance'

const ImageTransports = lazy(() => import('@/components/ImageTransports'))
const VideoTransports = lazy(() => import('@/components/VideoTransports'))
const LiveVideoStudio = lazy(() => import('@/components/LiveVideoStudio'))
const Model3dGenerator = lazy(() => import('@/components/Model3dGenerator'))
const NanoBanana3Studio = lazy(() => import('@/components/NanoBanana3Studio'))
const OmniStudio = lazy(() => import('@/components/OmniStudio'))
const SeedanceStudio = lazy(() => import('@/components/SeedanceStudio'))
const VideoGenerator = lazy(() => import('@/components/VideoGenerator'))
const WorldStudio = lazy(() => import('@/components/WorldStudio'))
const tabs = [
  ['image', 'Image'],
  ['video', 'Video'],
  ['live', 'Live'],
  ['world', 'World'],
  ['3d', '3D'],
  ['nb3', 'Nano Banana 3'],
  ['omni', 'Omni'],
  ['seedance', 'Seedance'],
] as const

function MediaPage() {
  const { tab: activeTab = 'image', transports } = Route.useSearch()
  const [open, setOpen] = useState(false)
  const [envStatus, setEnvStatus] = useState<Record<string, boolean>>({})
  const { prompt } = useByok(byok)
  useEffect(() => {
    void byok.ready()
    void getEnvKeyStatus()
      .then(setEnvStatus)
      .catch(() => setEnvStatus({}))
  }, [])
  useEffect(() => {
    if (prompt) setOpen(true)
  }, [prompt])
  // Preserve pending intents when switching tabs unmounts either panel.
  const [imageRequest] = useState(createPixelRouterRequest)
  const [videoRequest] = useState(createPixelRouterRequest)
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
    <main className="min-h-[calc(100dvh-72px)] bg-gray-900 px-4 py-8 text-white">
      <div className="max-w-3xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <h1 className="text-3xl font-bold">Media</h1>
          <ByokKeyDialog
            open={open}
            onOpenChange={setOpen}
            envStatus={envStatus}
            highlightProvider={prompt?.provider}
          />
        </div>
        <nav className="flex flex-wrap gap-2 mb-5 text-sm" aria-label="Media">
          {tabs.map(([id, label]) => (
            <Link
              key={id}
              to="/media"
              search={{ tab: id }}
              activeOptions={{ exact: true }}
              aria-current={activeTab === id ? 'page' : undefined}
              data-selected={activeTab === id}
              className="px-3 py-2 rounded-lg text-gray-300 hover:bg-gray-800 data-[selected=true]:bg-gray-700 data-[selected=true]:text-white"
            >
              {label}
            </Link>
          ))}
          {(
            [
              ['/generations/speech', 'Speech'],
              ['/generations/audio', 'Audio'],
              ['/generations/transcription', 'Transcription'],
            ] as const
          ).map(([to, label]) => (
            <Link
              key={to}
              to={to}
              className="px-3 py-2 rounded-lg text-gray-300 hover:bg-gray-800"
            >
              {label}
            </Link>
          ))}
        </nav>
        <div className="bg-gray-800/50 border border-gray-700 rounded-xl p-4 sm:p-6">
          <Suspense fallback={<p>Loading studio…</p>}>
            {activeTab === 'nb3' ? (
              <NanoBanana3Studio />
            ) : activeTab === 'image' ? (
              transports ? (
                <ImageTransports />
              ) : (
                <ImageGenerator
                  pixelRouterRequest={imageRequest}
                  onImageGenerated={setLastGeneratedImage}
                />
              )
            ) : activeTab === 'video' ? (
              transports ? (
                <VideoTransports />
              ) : (
                <VideoGenerator
                  pixelRouterRequest={videoRequest}
                  initialImageUrl={lastGeneratedImage}
                />
              )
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
          </Suspense>
        </div>
        {(activeTab === 'image' || activeTab === 'video') && (
          <Link
            className="block mt-5 text-sm text-orange-300 hover:underline"
            to="/media"
            search={{
              tab: activeTab,
              transports: transports ? undefined : true,
            }}
          >
            {transports
              ? 'Back to provider selection'
              : 'Compare streaming, direct, and server function calls with Grok →'}
          </Link>
        )}
      </div>
    </main>
  )
}

export const Route = createFileRoute('/media')({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: (typeof tabs)[number][0]; transports?: boolean } => ({
    tab: tabs.find(([id]) => id === search.tab)?.[0],
    transports: search.transports === true || undefined,
  }),
  component: MediaPage,
})
