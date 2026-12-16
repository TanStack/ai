import type { Page } from 'playwright-core'

/**
 * Locate one enabled Chromium control by its exact accessible name and role.
 * Returns viewport coordinates for the computer driver. Unknown, ambiguous,
 * covered or moving targets give the turn back to the caller.
 */
export async function findBrowserControl({
  page,
  role,
  name,
  signal,
}: {
  page: Page
  role:
    | 'button'
    | 'checkbox'
    | 'radio'
    | 'link'
    | 'textbox'
    | 'combobox'
    | 'tab'
    | 'menuitem'
    | 'switch'
  name: string
  signal?: AbortSignal
}) {
  signal?.throwIfAborted()
  const viewport = page.viewportSize()
  if (!viewport || !name.trim()) return undefined
  const session = await page
    .context()
    .newCDPSession(page)
    .catch(() => undefined)
  if (!session) {
    signal?.throwIfAborted()
    return undefined
  }
  try {
    // The browser computes names, including aria-labelledby and native labels.
    // Never send the tree, field values or page text to the model.
    const locate = async () => {
      signal?.throwIfAborted()
      const { nodes } = await session.send('Accessibility.getFullAXTree')
      const matches = nodes.filter(
        (node) =>
          !node.ignored &&
          node.role?.value === role &&
          node.name?.value === name &&
          !node.properties?.some(
            (prop) => prop.name === 'disabled' && prop.value.value,
          ),
      )
      const id = matches[0]?.backendDOMNodeId
      if (!id || matches.length !== 1) return undefined
      const { model } = await session.send('DOM.getBoxModel', {
        backendNodeId: id,
      })
      const [x1, y1, , , x2, y2] = model.border
      if (
        x1 === undefined ||
        y1 === undefined ||
        x2 === undefined ||
        y2 === undefined
      )
        return undefined
      const x = Math.round((x1 + x2) / 2)
      const y = Math.round((y1 + y2) / 2)
      if (!(x >= 0 && y >= 0 && x < viewport.width && y < viewport.height))
        return undefined
      const hit = await session.send('DOM.getNodeForLocation', { x, y })
      return hit.backendNodeId === id ? { id, x, y } : undefined
    }
    const before = await locate()
    if (!before) return undefined
    const after = await locate()
    signal?.throwIfAborted()
    if (after?.id === before.id && after.x === before.x && after.y === before.y)
      return { x: after.x, y: after.y }
  } catch {
    signal?.throwIfAborted()
  } finally {
    await session.detach().catch(() => {})
  }
  return undefined
}
