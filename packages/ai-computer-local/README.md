<div align="center">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="https://tanstack.com/api/readme/ai.png?theme=dark"
    />
    <source
      media="(prefers-color-scheme: light)"
      srcset="https://tanstack.com/api/readme/ai.png"
    />
    <img
      src="https://tanstack.com/api/readme/ai.png"
      alt="TanStack AI"
      width="900"
    />
  </picture>
</div>

<br />

# @tanstack/ai-computer-local

Local computer driver for TanStack AI computer use.

Let the model use the machine that runs `chat()`, on Windows, macOS, or Linux. On macOS and Windows, the model reads the buttons, fields and text of the front window. It also sees screenshots of your main screen. Then it moves your real mouse and presses your real keys.

CAUTION: Watch the model while it uses your computer. It can do what you can do there. If you cannot watch it, use `@tanstack/ai-computer-sandbox` or a VM.

## Installation

```bash
pnpm add @tanstack/ai-computer-local @tanstack/ai-computer-use @jitsi/robotjs
```

`@jitsi/robotjs` has prebuilt binaries for Windows, macOS, and Linux. If pnpm asks to allow its install script, you can deny it.

## Usage

1. On macOS, give the Accessibility and Screen Recording permissions to the app that runs Node. Install the Xcode Command Line Tools with `xcode-select --install`. On Windows, make sure that the .NET Framework 4.x is installed. Without the compiler or the Accessibility permission, the driver logs one warning and reads no controls.
2. On Linux, use an X11 session. Wayland is not supported.
3. Create the computer with `localComputer()`:

```typescript
import { createComputerUse } from '@tanstack/ai-computer-use'
import { localComputer } from '@tanstack/ai-computer-local'

const computerUse = createComputerUse({
  driver: localComputer(),
})
```

4. Give `computerUse.tools`, `middleware`, `interrupt`, and the thread id to `chat()`. The model can now use your computer.

`localComputer()` takes these options.

- `accessibility`: read the controls and text of the front window on macOS and Windows. The default is on. Set `{ readText: false }` to skip static text and field values, or `false` to use only screenshots.
- `realtime`: keep the controls and the macOS screen stream ready between commands. The default is on. Call `driver.close()` to stop them at once.
- `allowMenu`: a function that approves a native menu path before the driver selects it.
- `browser`: a separate browser for tasks with `target: 'browser'`.
- `display`: the size of the screenshots that the model sees. The default is your screen size, scaled down to fit in 1280 x 800.
- `robot`: the object that moves the mouse and presses the keys. The default is `@jitsi/robotjs`.
- `controls` takes a session or both platform targets. Close `driver.controls` in `finally`.

## Choose a window at runtime

Pass both selectors to `localComputer`. The machine running Node calls only its own selector, once, on the first observation. Match the foreground app the user approved.

```ts
import { localComputer } from '@tanstack/ai-computer-local'

export function forEditor(bundleId: string, processName: string) {
  return localComputer({
    controls: {
      mac: (apps) => apps.find((a) => a.frontmost && a.bundleId === bundleId),
      windows: (apps) =>
        apps.find((a) => a.frontmost && a.name === processName),
    },
  })
}
```

For web pages, [require a trusted document URL](https://tanstack.com/ai/latest/docs/computer-use/drivers#choose-controls-for-macos-and-windows). If no window matches, `runPlan` returns `unavailable`.

## Choose a window on Windows

Call `listWindowsApplications()` to let the user choose a window. Keep the list local. Use both the process ID and the window handle because one process can own several windows.

Bring the chosen window to the front on the main display. To find a Preview button on a trusted page, pass its exact URL.

```ts
import { findWindowsControl, localComputer } from '@tanstack/ai-computer-local'

export function findPreview(pid: number, hwnd: number, url: string) {
  const driver = localComputer()
  return findWindowsControl({
    pid,
    hwnd,
    url,
    display: driver.display,
    role: 'Button',
    name: 'Preview',
  })
}
```

The helper returns driver coordinates without a click. If it cannot check one exact match, it returns `undefined`.

For a [native plan](https://tanstack.com/ai/latest/docs/computer-use/action-resolver#stream-a-plan-to-native-controls), pass `windowsControls({ pid, hwnd, url })` as `controls`. After navigation, check the destination and start a new session. The window limit does not restrict desktop screenshots or mouse and keyboard actions.

The helper skips password fields. By default, it omits field values and static text. Only enable `readText` in a trusted window. Control names can still contain private data.

## What the driver does

- It scales each screenshot down to `display`, and each click up to the screen.
- It maps `KeyboardEvent.key` names, like `Control` and `ArrowLeft`, to robotjs names.
- It supports `zoom` and `cursorPosition`. It has no `navigate` and no `back` or `forward` mouse buttons.
- Every thread shares your one computer, so it serves one conversation at a time.

See the [drivers guide](https://tanstack.com/ai/latest/docs/computer-use/drivers#your-own-computer) for more.

## Tests

```bash
pnpm --filter @tanstack/ai-computer-local test:lib
```
