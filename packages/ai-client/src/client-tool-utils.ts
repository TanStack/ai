/**
 * The `setResultMetadata` of a client tool context. Result metadata works
 * only in server tools, so this setter always throws. The tool call then
 * gets an error result.
 */
export function rejectClientResultMetadata() {
  throw new Error(
    'setResultMetadata works only in server tools. A client tool can return the data in its output or keep it in app state.',
  )
}
