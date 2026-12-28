export function parseSseDataLine(line: string): string {
  if (!line.startsWith('data:')) {
    return line
  }

  return line.charCodeAt(5) === 32 ? line.slice(6) : line.slice(5)
}
