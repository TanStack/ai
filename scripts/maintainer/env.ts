/** Shared entry-point plumbing: token and forge resolution, step-summary output. */

import { exec, execFile } from 'node:child_process'
import { appendFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import type { ToolsetConfig } from './types.ts'

const execAsync = promisify(exec)
const execFileAsync = promisify(execFile)

/**
 * Find the Source token: `SOURCE_MAINTAINER_TOKEN`, then `TSS_TOKEN`, then the
 * token of the `src` CLI login. Never logs the token.
 */
export async function resolveToken() {
  // `||` and not `??`: CI gives an unset secret as an empty string.
  const fromEnv = process.env.SOURCE_MAINTAINER_TOKEN || process.env.TSS_TOKEN
  if (fromEnv) return fromEnv
  try {
    // exec and not execFile: on Windows `src` is a .cmd file, which needs a shell.
    // The command is a fixed string, so the shell adds no injection risk.
    const { stdout } = await execAsync('src auth token')
    const token = stdout.trim()
    if (token) return token
  } catch {
    // fall through to the error below
  }
  throw new Error(
    'No TanStack Source token: set SOURCE_MAINTAINER_TOKEN or TSS_TOKEN, or log in to the src CLI (`src auth login`).',
  )
}

/**
 * Find a GitHub token: `GITHUB_TOKEN`, then `GH_TOKEN`, then the token of the
 * `gh` CLI login. Never logs the token.
 */
export async function resolveGitHubToken() {
  const fromEnv = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN
  if (fromEnv) return fromEnv
  try {
    const { stdout } = await execFileAsync('gh', ['auth', 'token'])
    const token = stdout.trim()
    if (token) return token
  } catch {
    // fall through to the error below
  }
  throw new Error(
    'No GitHub token: set GITHUB_TOKEN, or authenticate the gh CLI (`gh auth login`).',
  )
}

/** The Source API base URL (`TSS_FORGE_URL`) and the `owner/name` repo (`TSS_REPO`). */
export function resolveForge(config: ToolsetConfig) {
  const baseUrl = (
    process.env.TSS_FORGE_URL || 'https://source.tanstack.com/api/v1'
  ).replace(/\/+$/, '')
  return { baseUrl, repo: process.env.TSS_REPO || config.repo }
}

export function isDryRun(): boolean {
  return (
    process.argv.includes('--dry-run') ||
    ['1', 'true'].includes((process.env.DRY_RUN ?? '').toLowerCase())
  )
}

/** Append markdown to the GitHub Actions step summary when running in CI. */
export async function writeStepSummary(markdown: string): Promise<void> {
  const path = process.env.GITHUB_STEP_SUMMARY
  if (path) await appendFile(path, `${markdown}\n`)
}
