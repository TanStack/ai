import type { ComputerControl, ControlSession } from '@tanstack/ai-computer-use'
import type { ElementHandle, Locator } from 'playwright-core'
import type { PlaywrightPageLike } from './driver'

/** Map exact accessible names to the HTML controls a plan may use. */
export type BrowserControls = Readonly<
  Record<string, 'textbox' | 'button' | 'checkbox' | 'radio'>
>

export function browserControls(
  page: PlaywrightPageLike,
  controls: BrowserControls,
): ControlSession {
  const targets = Object.entries(controls).map(([name, role], index) => {
    if (!page.getByRole)
      throw new TypeError('Named controls require a Playwright page.')
    return {
      id: index + 1,
      name,
      role,
      locator: page.getByRole(role, { name, exact: true }),
    }
  })
  const handles = new Map<number, ElementHandle<Node>>()
  let closed = false
  let revision = 0
  let latest: ReadonlyArray<ComputerControl> | undefined

  // A locator alone would silently follow a replacement with the same name.
  async function read(
    target: (typeof targets)[number],
  ): Promise<ComputerControl | undefined> {
    const { id, role, name, locator } = target
    if (!name.trim() || closed) return
    let element = handles.get(id)
    if (!element) {
      const matches = await locator.elementHandles()
      if (closed || matches.length !== 1 || !matches[0] || handles.has(id)) {
        await Promise.all(matches.map((match) => match.dispose()))
        return
      }
      element = matches[0]
      handles.set(id, element)
    }
    const state = await readElement(locator, element, role)
    if (state) return { id, name, role, ...state }
    return
  }

  async function snapshot(signal?: AbortSignal) {
    signal?.throwIfAborted()
    try {
      const list = await Promise.all(targets.map(read))
      signal?.throwIfAborted()
      if (!closed && list.every((c) => c !== undefined)) return list
    } catch {
      signal?.throwIfAborted()
    }
    return undefined
  }

  function release() {
    for (const handle of handles.values()) void handle.dispose().catch(() => {})
    handles.clear()
  }

  return {
    async observe(signal) {
      const token = ++revision
      latest = undefined
      const current = await snapshot(signal)
      if (token !== revision) return undefined
      // A page load or a remount replaced an element. This read fails, so a
      // running plan stops. The next read pins the current elements.
      if (!current) release()
      latest = current
      return latest
    },
    async perform(step, signal, observation) {
      signal?.throwIfAborted()
      const token = ++revision
      const approved = latest
      latest = undefined
      const element = handles.get(step.id)
      if (
        !element ||
        !approved ||
        (observation && observation !== approved) ||
        !approved[step.id - 1]?.actions.includes(step.type)
      )
        return false
      const current = await snapshot(signal)
      if (
        !current ||
        token !== revision ||
        JSON.stringify(current) !== JSON.stringify(approved)
      )
        return false
      signal?.throwIfAborted()
      // Use only the pinned element, never retry a failed write ourselves.
      const options = { timeout: 1000 }
      try {
        if (step.type === 'fill') await element.fill(step.text, options)
        else if (step.type === 'press') await element.click(options)
        else if (step.type === 'select') {
          if (!step.selected && current[step.id - 1]?.role === 'radio')
            return false
          await element.setChecked(step.selected, options)
        } else return false
        return true
      } catch {
        signal?.throwIfAborted()
        return false
      }
    },
    close() {
      revision++
      closed = true
      latest = undefined
      release()
    },
  }
}

function readElement(
  locator: Locator,
  element: ElementHandle<Node>,
  role: BrowserControls[string],
) {
  return locator.evaluateAll(
    (
      matches,
      pinned,
    ):
      | Pick<ComputerControl, 'value' | 'focused' | 'selected' | 'actions'>
      | undefined => {
      const node = matches[0]
      if (matches.length !== 1 || !node || node !== pinned.element) return
      const { x, y, width, height } = node.getBoundingClientRect()
      const hit = document.elementFromPoint(x + width / 2, y + height / 2)
      const enabled =
        !node.matches(':disabled') &&
        !node.closest('[aria-disabled="true"],[inert]') &&
        hit &&
        node.contains(hit) &&
        !node.querySelector(
          'a,button,input,select,textarea,[tabindex],[contenteditable],' +
            '[role]:not([role="img" i],[role="none" i],[role="presentation" i])',
        )
      const focused = document.activeElement === node
      if (
        pinned.role === 'textbox' &&
        (node instanceof HTMLTextAreaElement ||
          (node instanceof HTMLInputElement &&
            ['text', 'email', 'url', 'tel'].includes(node.type)))
      ) {
        return {
          focused,
          value: node.value,
          actions: enabled && !node.readOnly ? ['fill'] : [],
        }
      }
      if (pinned.role === 'button' && node instanceof HTMLButtonElement) {
        return { focused, actions: enabled ? ['press'] : [] }
      }
      if (
        (pinned.role === 'checkbox' || pinned.role === 'radio') &&
        node instanceof HTMLInputElement &&
        node.type === pinned.role
      ) {
        return {
          focused,
          selected: node.indeterminate ? null : node.checked,
          actions: enabled && !node.indeterminate ? ['select'] : [],
        }
      }
      return
    },
    { element, role },
  )
}
