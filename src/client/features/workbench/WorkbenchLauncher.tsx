/**
 * Workbench right-sidebar tab body and header launcher button components.
 *
 * @module client/features/workbench/WorkbenchLauncher
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AGY_PROJECTION_KEY } from '../../../shared/constants.js'
import { GeminiAuroraIcon } from '../brand-marks/BrandIcons.js'
import type { EngineStore } from '../engine-toggle/store.js'
import { projectedFamily } from '../engine-toggle/session.js'
import { fetchWorkbenchSnapshot, formatMessageTemplate, getWorkbenchCounts } from './api.js'
import type { WorkbenchTranslate } from './AgentTreeView.js'
import { isSwarmPluginEnabled, WorkbenchPanel } from './WorkbenchPanel.js'
import type { LOCALE_NS } from '../../messages.js'

const LAUNCHER_POLL_MS = 5000

export interface SidebarRightServiceLike {
  readonly mounted: { getSnapshot(): SessionId | undefined }
  openTab(kind: string, options?: unknown): void
  openTabIn?(sessionId: SessionId, kind: string, options?: unknown): void
}

export interface SidebarRightTabsServiceLike {
  register(definition: {
    readonly id: string
    readonly kind: string
    readonly priority?: 'extension' | 'builtin' | 'fallback'
    readonly keepMounted?: boolean
    readonly title: (address: string) => string
    readonly guide?: readonly {
      readonly id: string
      readonly order: number
      readonly title: () => string
      readonly description?: () => string
    }[]
  }): () => void
}

export type ScopedSidebarRightContext = Context & {
  readonly sidebarRight: SidebarRightServiceLike
  readonly sidebarRightTabs: SidebarRightTabsServiceLike
}

export type WorkbenchTabBodyProps = {
  readonly sessionId: SessionId
  readonly useTabInfo: () => {
    readonly tab: {
      readonly visible: boolean
      readonly actions: { bindCommands(commands: { readonly refresh?: () => void }): () => void }
    }
  }
} & PropsLocale<typeof LOCALE_NS>

export type WorkbenchHeaderActionProps = PropsRuntime<'conversation.session.header.actions'> & PropsLocale<typeof LOCALE_NS>

export function WorkbenchTabBody({
  sessionId,
  useTabInfo,
  engine,
  t,
}: WorkbenchTabBodyProps & { readonly engine: EngineStore }) {
  const { tab } = useTabInfo()
  const bindRefresh = useCallback((refresh: () => void) => tab.actions.bindCommands({ refresh }), [tab.actions])
  return <WorkbenchPanel sessionId={String(sessionId)} visible={tab.visible} engine={engine} bindRefresh={bindRefresh} t={t as WorkbenchTranslate} />
}

function LauncherButton({
  sessionId,
  show,
  onOpen,
  t,
}: {
  readonly sessionId: WorkbenchHeaderActionProps['sessionId']
  readonly show: boolean
  readonly onOpen: (sessionId: WorkbenchHeaderActionProps['sessionId']) => void
  readonly t: WorkbenchTranslate
}) {
  const [activeCount, setActiveCount] = useState(0)

  useEffect(() => {
    if (!show || !sessionId) {
      setActiveCount(0)
      return undefined
    }
    let stopped = false
    let controller: AbortController | null = null
    const poll = async () => {
      if (stopped) return
      controller?.abort()
      controller = new AbortController()
      try {
        const snapshot = await fetchWorkbenchSnapshot(String(sessionId), controller.signal)
        if (!stopped && !controller.signal.aborted) setActiveCount(getWorkbenchCounts(snapshot).active)
      } catch {
        // Degrade quietly if workbench snapshot is temporarily unavailable.
      }
    }
    void poll()
    const timer = window.setInterval(() => { if (!document.hidden) void poll() }, LAUNCHER_POLL_MS)
    return () => {
      stopped = true
      window.clearInterval(timer)
      controller?.abort()
    }
  }, [sessionId, show])

  if (!show) return null
  const label = activeCount > 0
    ? formatMessageTemplate(t('workbench.launcherActive'), { count: activeCount })
    : t('workbench.launcherLabel')

  return (
    <button type="button" className="agy-wb-launcher" onClick={() => onOpen(sessionId)} title={label} aria-label={label} data-agy-workbench-launcher="">
      <GeminiAuroraIcon size={13} />
      <span>{t('workbench.launcherShort')}</span>
      {activeCount > 0 && <span className="agy-wb-launcher-badge">{activeCount}</span>}
    </button>
  )
}

function ProjectedLauncher({ sessionId, useProjection, engine, onOpen, t }: {
  readonly sessionId: WorkbenchHeaderActionProps['sessionId']
  readonly useProjection: NonNullable<WorkbenchHeaderActionProps['useProjection']>
  readonly engine: EngineStore
  readonly onOpen: (sessionId: WorkbenchHeaderActionProps['sessionId']) => void
  readonly t: WorkbenchHeaderActionProps['t']
}) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const runtime = useProjection(AGY_PROJECTION_KEY)
  const model = useProjection('modelSelection')
  const show = isSwarmPluginEnabled(snap) && snap.family === 'agy-acp' && projectedFamily(runtime, model) === 'agy-acp'
  return <LauncherButton sessionId={sessionId} show={show} onOpen={onOpen} t={t as WorkbenchTranslate} />
}

function UnprojectedLauncher({ sessionId, engine, onOpen, t }: {
  readonly sessionId: WorkbenchHeaderActionProps['sessionId']
  readonly engine: EngineStore
  readonly onOpen: (sessionId: WorkbenchHeaderActionProps['sessionId']) => void
  readonly t: WorkbenchHeaderActionProps['t']
}) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const show = isSwarmPluginEnabled(snap) && snap.family === 'agy-acp'
  return <LauncherButton sessionId={sessionId} show={show} onOpen={onOpen} t={t as WorkbenchTranslate} />
}

export function WorkbenchHeaderLauncher({
  props,
  engine,
  onOpen,
}: {
  readonly props: WorkbenchHeaderActionProps
  readonly engine: EngineStore
  readonly onOpen: (sessionId: WorkbenchHeaderActionProps['sessionId']) => void
}) {
  return props.useProjection
    ? <ProjectedLauncher sessionId={props.sessionId} useProjection={props.useProjection} engine={engine} onOpen={onOpen} t={props.t} />
    : <UnprojectedLauncher sessionId={props.sessionId} engine={engine} onOpen={onOpen} t={props.t} />
}
