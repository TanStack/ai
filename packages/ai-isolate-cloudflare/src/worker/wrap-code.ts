/**
 * Code wrapping utilities for the Cloudflare Worker.
 * Extracted for testability without a live worker_loader binding.
 */

import type { ToolResultPayload, ToolSchema } from '../types'

// Tool names are interpolated into generated JS as (1) function identifiers
// and (2) string literals. Rejecting anything outside this pattern closes
// the injection vector that would otherwise let a malicious tool name
// break out of the wrapper.
const VALID_TOOL_NAME = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/

// Reserved words and contextual keywords that look like identifiers but can't
// be used as JS function names. Catching them here gives callers a clear
// "Invalid tool name" error at generation time instead of a cryptic
// SyntaxError when the wrapped code is eval'd.
const RESERVED_TOOL_NAMES = new Set([
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'new',
  'null',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
  'let',
  'static',
  'implements',
  'interface',
  'package',
  'private',
  'protected',
  'public',
  'await',
  'async',
])

function assertSafeToolName(name: string): void {
  if (!VALID_TOOL_NAME.test(name)) {
    throw new Error(
      `Invalid tool name '${name}': must match ${VALID_TOOL_NAME} (letters, digits, _, $; cannot start with a digit)`,
    )
  }
  if (RESERVED_TOOL_NAMES.has(name)) {
    throw new Error(`Invalid tool name '${name}': reserved JavaScript keyword`)
  }
}

/**
 * Generate tool wrapper code that collects calls or returns cached results.
 *
 * Tool calls are identified by a sequential index (__toolCallIdx) rather than
 * by hashing the input. This avoids mismatches when re-executing code whose
 * inputs contain non-deterministic values (e.g. random UUIDs).
 */
export function generateToolWrappers(
  tools: Array<ToolSchema>,
  toolResults?: Record<string, ToolResultPayload>,
): string {
  const wrappers: Array<string> = []

  for (const tool of tools) {
    assertSafeToolName(tool.name)
    if (toolResults) {
      wrappers.push(`
        async function ${tool.name}(input) {
          const callId = 'tc_' + (__toolCallIdx++);
          const result = __toolResults[callId];
          if (!result) {
            return __requestTool({ id: callId, name: '${tool.name}', args: input ?? {} });
          }
          if (!result.success) {
            throw new Error(result.error || 'Tool call failed');
          }
          return result.value;
        }
      `)
    } else {
      wrappers.push(`
        async function ${tool.name}(input) {
          const callId = 'tc_' + (__toolCallIdx++);
          return __requestTool({ id: callId, name: '${tool.name}', args: input ?? {} });
        }
      `)
    }
  }

  return wrappers.join('\n')
}

/**
 * Wrap user code in an async IIFE with tool wrappers
 */
export function wrapCode(
  code: string,
  tools: Array<ToolSchema>,
  toolResults?: Record<string, ToolResultPayload>,
): string {
  const toolWrappers = generateToolWrappers(tools, toolResults)
  const toolResultsJson = toolResults ? JSON.stringify(toolResults) : '{}'

  return `
    (async function() {
      // Tool call tracking (sequential index for stable IDs across re-executions)
      let __toolCallIdx = 0;
      const __pendingToolCalls = [];
      const __toolResults = ${toolResultsJson};
      const __logs = [];

      // A tool call without a result ends the round, and never settles: guest
      // code can neither catch it nor go on without the result. The round also
      // takes the calls from the microtasks that were queued before it ended.
      // Their order, and so their ids, stay the same when the code runs again.
      let __roundEnded = false;
      let __endRound;
      const __roundEnd = new Promise((resolve) => { __endRound = resolve; });
      function __requestTool(call) {
        if (!__roundEnded && __pendingToolCalls.push(call) === 1) {
          Promise.resolve().then(() => {
            __roundEnded = true;
            __endRound();
          });
        }
        return new Promise(() => {});
      }

      // Console capture
      const __formatConsoleArg = (arg) => {
        try {
          if (typeof arg === 'object' && !(arg instanceof Error)) {
            const json = JSON.stringify(arg);
            if (json !== undefined) return json;
          }
        } catch {}
        try {
          return String(arg);
        } catch {
          return '[Unserializable]';
        }
      };
      const console = {
        log: (...args) => __logs.push(args.map(__formatConsoleArg).join(' ')),
        error: (...args) => __logs.push('ERROR: ' + args.map(__formatConsoleArg).join(' ')),
        warn: (...args) => __logs.push('WARN: ' + args.map(__formatConsoleArg).join(' ')),
        info: (...args) => __logs.push('INFO: ' + args.map(__formatConsoleArg).join(' ')),
      };

      const __needTools = () => ({
        status: 'need_tools',
        toolCalls: __pendingToolCalls,
        logs: __logs
      });

      // Tool wrappers
      ${toolWrappers}

      try {
        // Execute user code
        const __userResult = await Promise.race([(async function() {
          ${code}
        })(), __roundEnd]);

        // Tool calls needed - return pending calls
        if (__pendingToolCalls.length > 0) return __needTools();

        return {
          status: 'done',
          success: true,
          value: __userResult,
          logs: __logs
        };
      } catch (__error) {
        if (__pendingToolCalls.length > 0) return __needTools();

        // Regular error
        return {
          status: 'done',
          success: false,
          error: {
            name: __error.name || 'Error',
            message: __error.message || String(__error),
            stack: __error.stack
          },
          logs: __logs
        };
      }
    })()
  `
}
