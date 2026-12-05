import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { MIN_RECOMMENDED_AGY_VERSION } from '../../shared/constants.js'
import type { AgyAdvertisedModel } from '../../shared/contracts.js'
import { AcpAgentLink, type AcpCatalogState } from './agent-link.js'

const execFileAsync = promisify(execFile)

export interface AgyBinaryInfo {
  readonly installed: boolean
  readonly path: string | null
  readonly version: string | null
  readonly versionWarning: string | null
}

function parseSemverTuple(raw: string): [number, number, number] | null {
  const m = raw.trim().match(/(\d+)\.(\d+)\.(\d+)/)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

export function isVersionBelow(version: string | null, minVersion: string): boolean {
  if (!version) return false
  const a = parseSemverTuple(version)
  const b = parseSemverTuple(minVersion)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) {
    if (a[i]! < b[i]!) return true
    if (a[i]! > b[i]!) return false
  }
  return false
}

/**
 * Manages the `agy acp --process-per-session --stdio` link lifecycle,
 * binary/version probing, and model catalog caching.
 */
export class AgyProcessPool {
  private mainLink: AcpAgentLink | undefined
  private connectPromise: Promise<AcpAgentLink> | undefined
  private binaryCache: AgyBinaryInfo | undefined
  private binaryProbePromise: Promise<AgyBinaryInfo> | undefined
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly getAgyBin: () => string,
    private readonly onCatalogUpdated: (models: readonly AgyAdvertisedModel[]) => void,
  ) {}

  async probeBinary(force = false): Promise<AgyBinaryInfo> {
    if (!force && this.binaryCache) return this.binaryCache
    if (!force && this.binaryProbePromise) return this.binaryProbePromise

    const bin = this.getAgyBin()
    this.binaryProbePromise = (async () => {
      try {
        let resolvedPath: string | null = null
        try {
          const whichRes = await execFileAsync('which', [bin], { timeout: 3000 })
          resolvedPath = whichRes.stdout.trim() || bin
        } catch {
          resolvedPath = null
        }

        if (!resolvedPath && !bin.includes('/')) {
          const info: AgyBinaryInfo = {
            installed: false,
            path: null,
            version: null,
            versionWarning: `Binary "${bin}" not found in PATH.`,
          }
          this.binaryCache = info
          return info
        }

        try {
          const verRes = await execFileAsync(resolvedPath ?? bin, ['--version'], { timeout: 5000 })
          const rawVer = verRes.stdout.trim().split(/\s+/)[0] ?? null
          const below = isVersionBelow(rawVer, MIN_RECOMMENDED_AGY_VERSION)
          const info: AgyBinaryInfo = {
            installed: true,
            path: resolvedPath ?? bin,
            version: rawVer,
            versionWarning: below
              ? `agy ${rawVer} is below recommended ${MIN_RECOMMENDED_AGY_VERSION}; upgrade recommended for reliable ACP cancellation & subagents.`
              : null,
          }
          this.binaryCache = info
          return info
        } catch (err) {
          const info: AgyBinaryInfo = {
            installed: false,
            path: resolvedPath,
            version: null,
            versionWarning: `Failed to execute "${bin} --version": ${err instanceof Error ? err.message : String(err)}`,
          }
          this.binaryCache = info
          return info
        }
      } finally {
        this.binaryProbePromise = undefined
      }
    })()

    return this.binaryProbePromise
  }

  getCachedModels(): readonly AgyAdvertisedModel[] {
    return this.mainLink?.catalog.models ?? []
  }

  getCachedCatalogState(): AcpCatalogState | undefined {
    return this.mainLink?.catalog
  }

  async ensureLink(signal?: AbortSignal): Promise<AcpAgentLink> {
    if (this.disposed) throw new Error('dsh-agy-acp: process pool is disposed')
    if (this.mainLink && !this.mainLink.closed) return this.mainLink
    if (this.connectPromise) return this.connectPromise

    this.connectPromise = (async () => {
      const bin = this.getAgyBin()
      const child = spawn(bin, ['acp', '--process-per-session', '--stdio'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: process.env,
      })

      let spawnError: unknown
      const onSpawnError = (err: unknown): void => {
        spawnError = err
        if (this.mainLink === link) this.mainLink = undefined
      }
      child.once('error', onSpawnError)

      child.stderr.on('data', (chunk: Buffer) => {
        const msg = chunk.toString('utf8').trim()
        if (msg) this.ctx.logger.debug(`[agy-acp stderr] ${msg}`)
      })

      const link = new AcpAgentLink(
        child,
        (catalog) => this.onCatalogUpdated(catalog.models),
        () => {
          if (this.mainLink === link) this.mainLink = undefined
        },
      )

      const spawnPromise = new Promise<never>((_resolve, reject) => {
        child.once('error', reject)
      })

      try {
        await Promise.race([link.initialize(signal), spawnPromise])
        if (spawnError !== undefined) throw spawnError
        this.mainLink = link
        return link
      } catch (err) {
        await link.close().catch(() => {})
        throw err
      } finally {
        child.off('error', onSpawnError)
        this.connectPromise = undefined
      }
    })()

    return this.connectPromise
  }

  /**
   * Ensure the catalog is populated (creates and immediately ignores a
   * discovery session if no session has populated models yet).
   */
  async discoverModels(cwd: string, signal?: AbortSignal): Promise<readonly AgyAdvertisedModel[]> {
    const link = await this.ensureLink(signal)
    if (link.catalog.models.length > 0) return link.catalog.models
    await link.newSession(cwd, signal)
    return link.catalog.models
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const link = this.mainLink
    this.mainLink = undefined
    if (link) {
      await link.close().catch(() => {})
    }
  }
}
