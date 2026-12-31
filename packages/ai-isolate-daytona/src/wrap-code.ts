import { wrapReplayCode } from '@tanstack/ai-isolate'
import type { ToolResultPayload, ToolSchema } from './types'

export const DAYTONA_RESULT_MARKER = '__TANSTACK_AI_CODE_MODE_RESULT__'

export function wrapCode(
  code: string,
  tools: Array<ToolSchema>,
  toolResults?: Record<string, ToolResultPayload>,
  resultMarker = DAYTONA_RESULT_MARKER,
): string {
  return `
    const __hostConsole = globalThis.console;
    const __hostProcess = globalThis.process;

    ${wrapReplayCode(code, tools, toolResults)}
      .then(({ status, json }) => {
        __hostConsole.log(${JSON.stringify(resultMarker)} + json);
        // A suspended program can still have timers. Flush stdout before exit,
        // including when a tool argument could not be serialized.
        if (status !== 'done') {
          __hostProcess?.stdout.write('', () => __hostProcess.exit());
        }
      });
  `
}

/**
 * The same program for the JavaScript kernel of a v2 sandbox. The kernel ends
 * the run with the last statement, so that statement awaits the program. Keep
 * `await (` together: the kernel rejects a line break after `await`.
 */
export function wrapKernelCode(
  code: string,
  tools: Array<ToolSchema>,
  toolResults?: Record<string, ToolResultPayload>,
  resultMarker = DAYTONA_RESULT_MARKER,
): string {
  return `
    const __hostConsole = globalThis.console;

    await (${wrapReplayCode(code, tools, toolResults)})
      .then(({ json }) => {
        __hostConsole.log(${JSON.stringify(resultMarker)} + json);
      });
  `
}
