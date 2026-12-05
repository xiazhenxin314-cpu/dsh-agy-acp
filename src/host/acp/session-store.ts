import type { Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable, type Domain, type KvTable } from '@deepseek-ai/dsh-storage-domain'
import { z as zod } from 'zod'
import { getOptionalService } from '../service-lookup.js'

export interface AcpSessionRecord {
  readonly acpSessionId: string
  readonly cwd: string
  readonly syncedMessageCount: number
  readonly lastSurfaceReplaceGeneration: number
  readonly currentModel?: string
  readonly currentEffort?: string
}

const sessionRecordSchema: zod.ZodType<AcpSessionRecord> = zod.object({
  acpSessionId: zod.string().min(1),
  cwd: zod.string().min(1),
  syncedMessageCount: zod.number().int().nonnegative(),
  lastSurfaceReplaceGeneration: zod.number().int().nonnegative(),
  currentModel: zod.string().optional(),
  currentEffort: zod.string().optional(),
})

const AGY_DOMAIN_SPEC = defineDomain({
  name: 'agy_acp',
  version: 1,
  layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  tables: {
    sessions: domainTable<string, AcpSessionRecord>(sessionRecordSchema),
  },
})

/**
 * Durable DSH sessionId -> ACP session mapping backed by `ctx.storageDomain`
 * when mounted, falling back to process memory in minimal/test profiles.
 */
export class AcpSessionStore {
  private readonly memory = new Map<string, AcpSessionRecord>()
  private domain: Domain<typeof AGY_DOMAIN_SPEC> | undefined
  private table: KvTable<string, AcpSessionRecord> | undefined
  private openPromise: Promise<void> | undefined

  constructor(private readonly ctx: Context) {}

  async init(targetCtx: Context = this.ctx): Promise<void> {
    if (this.openPromise) return this.openPromise
    const storageDomain = getOptionalService<{ open(spec: typeof AGY_DOMAIN_SPEC): Promise<Domain<typeof AGY_DOMAIN_SPEC>> }>(
      targetCtx,
      'storageDomain',
    ) ?? getOptionalService<{ open(spec: typeof AGY_DOMAIN_SPEC): Promise<Domain<typeof AGY_DOMAIN_SPEC>> }>(
      this.ctx,
      'storageDomain',
    )
    if (!storageDomain) return
    this.openPromise = (async () => {
      try {
        const domain = await storageDomain.open(AGY_DOMAIN_SPEC)
        this.domain = domain
        const table = domain.table('sessions')
        this.table = table
        for (const [k, v] of table.entries()) {
          this.memory.set(k, v)
        }
      } catch (err) {
        this.ctx.logger.warn('dsh-agy-acp: storageDomain open failed, falling back to memory store:', err)
      }
    })()
    return this.openPromise
  }

  get(dshSessionId: string): AcpSessionRecord | undefined {
    return this.table?.get(dshSessionId) ?? this.memory.get(dshSessionId)
  }

  listSessionIds(): string[] {
    const ids = new Set<string>(this.memory.keys())
    if (this.table) {
      for (const [k] of this.table.entries()) {
        ids.add(k)
      }
    }
    return [...ids]
  }

  async set(dshSessionId: string, record: AcpSessionRecord): Promise<void> {
    this.memory.set(dshSessionId, record)
    if (this.table) {
      await this.table.put(dshSessionId, record)
    }
  }

  async delete(dshSessionId: string): Promise<void> {
    this.memory.delete(dshSessionId)
    if (this.table) {
      await this.table.delete(dshSessionId)
    }
  }

  async close(): Promise<void> {
    if (this.domain) {
      const d = this.domain
      this.domain = undefined
      this.table = undefined
      await d.close()
    }
  }
}
