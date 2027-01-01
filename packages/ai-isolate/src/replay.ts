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

export type ReplayResult = { success: boolean; value?: unknown; error?: string }

/**
 * Generate the async expression for one round of a replay-based isolate.
 * The expression resolves to { status, json }. Send json to the host.
 * For need_tools, run again with the results keyed by the requested ids.
 * Calls use their position because arguments can change between rounds.
 */
export function wrapReplayCode(
  code: string,
  tools: ReadonlyArray<{ name: string }>,
  toolResults: Record<string, ReplayResult> = {},
): string {
  const toolWrappers = tools.map(({ name }) => {
    assertSafeToolName(name)
    return `
      async function ${name}(input) {
        // Copy the input now: the program can change it before the round ends.
        // This comes before the id, so an input that JSON cannot hold uses none.
        const args = JSON.parse(JSON.stringify(input ?? {}));
        const callId = 'tc_' + (__toolCallIdx++);
        const result = __toolResults[callId];
        if (!result) {
          return __requestTool({ id: callId, name: '${name}', args });
        }
        if (!result.success) throw new Error(result.error || 'Tool call failed');
        return result.value;
      }
    `
  })

  return `
    (async function() {
      function __normalizeError(error) {
        if (!error || typeof error !== 'object') {
          return { name: 'Error', message: String(error) };
        }
        const read = (key) => {
          try {
            const value = error[key];
            return typeof value === 'string' ? value : undefined;
          } catch {
            return undefined;
          }
        };
        return {
          name: read('name') || 'Error',
          message: read('message') || 'Error',
          stack: read('stack'),
        };
      }

      // Serialize inside the sandbox. Even a user-defined toJSON can throw.
      function __finish(envelope) {
        try {
          return { status: envelope.status, json: JSON.stringify(envelope) };
        } catch (error) {
          const failure = { status: 'error', error: __normalizeError(error) };
          return { status: failure.status, json: JSON.stringify(failure) };
        }
      }

      function __formatConsoleArg(__arg) {
        if (typeof __arg === 'string') {
          return __arg;
        }

        try {
          // JSON.stringify makes '{}' from an error.
          if (__arg instanceof Error) return String(__arg);
          const __json = JSON.stringify(__arg);
          if (__json !== undefined) {
            return __json;
          }
        } catch {
          // Fall through to String(); logging must not fail user code.
        }

        try {
          return String(__arg);
        } catch {
          return '[Unserializable]';
        }
      }

      let __toolCallIdx = 0;
      const __pendingToolCalls = [];
      const __toolResults = ${JSON.stringify(toolResults)};
      const __logs = [];

      // A tool call without a result ends the round, and never settles: guest
      // code can neither catch it nor go on without the result. The round also
      // takes the calls from the microtasks that were queued before it ended.
      // Their order, and so their ids, stay the same when the code runs again.
      const __pending = new Promise(() => {});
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
        return __pending;
      }

      const console = {
        log: (...args) => __logs.push(args.map(__formatConsoleArg).join(' ')),
        error: (...args) => __logs.push('ERROR: ' + args.map(__formatConsoleArg).join(' ')),
        warn: (...args) => __logs.push('WARN: ' + args.map(__formatConsoleArg).join(' ')),
        info: (...args) => __logs.push('INFO: ' + args.map(__formatConsoleArg).join(' ')),
      };

      ${toolWrappers.join('\n')}

      let __value;
      try {
        __value = await Promise.race([(async function() {
          ${code}
        })(), __roundEnd]);
      } catch (__error) {
        if (!__pendingToolCalls.length) {
          return __finish({ status: 'done', success: false, error: __normalizeError(__error), logs: __logs });
        }
      }

      // A call without await can queue a tool even if the program returns or throws.
      if (__pendingToolCalls.length) {
        return __finish({ status: 'need_tools', toolCalls: __pendingToolCalls, logs: __logs });
      }
      return __finish({ status: 'done', success: true, value: __value, logs: __logs });
    })()
  `
}
