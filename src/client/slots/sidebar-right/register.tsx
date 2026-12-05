import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { AGY_PROJECTION_KEY, PLUGIN_ID } from '../../../shared/constants.js'
import { GeminiAuroraIcon } from '../../features/brand-marks/BrandIcons.js'
import type { EngineStore } from '../../features/engine-toggle/store.js'
import { projectedFamily } from '../../features/engine-toggle/session.js'
import {
  fetchWorkbenchSnapshot,
  formatMessageTemplate,
  getWorkbenchCounts,
} from '../../features/workbench/api.js'
import type { WorkbenchTranslate } from '../../features/workbench/AgentTreeView.js'
import {
  isSwarmPluginEnabled,
  WorkbenchPanel,
} from '../../features/workbench/WorkbenchPanel.js'
import { LOCALE_NS } from '../../messages.js'

export const WORKBENCH_TAB_ID = 'agy-swarm-workbench'
export const WORKBENCH_TAB_KIND = 'agy-swarm-workbench'

const LAUNCHER_POLL_MS = 5000

interface SidebarRightGuideEntryLike {
  readonly id: string
  readonly order: number
  readonly title: () => string
  readonly description?: () => string
}

interface SidebarRightTabDefinitionLike {
  readonly id: string
  readonly kind: string
  readonly priority?: 'extension' | 'builtin' | 'fallback'
  readonly keepMounted?: boolean
  readonly title: (address: string) => string
  readonly guide?: readonly SidebarRightGuideEntryLike[]
}

interface SidebarRightTabsServiceLike {
  register(definition: SidebarRightTabDefinitionLike): () => void
}

interface SidebarRightServiceLike {
  readonly mounted: { getSnapshot(): SessionId | undefined }
  openTab(kind: string, options?: unknown): void
  openTabIn?(sessionId: SessionId, kind: string, options?: unknown): void
}

interface SidebarRightTabInfoLike {
  readonly tab: {
    readonly visible: boolean
    readonly actions: {
      bindCommands(commands: { readonly refresh?: () => void }): () => void
    }
  }
}

type ScopedSidebarRightContext = Context & {
  readonly sidebarRight: SidebarRightServiceLike
  readonly sidebarRightTabs: SidebarRightTabsServiceLike
}

type TabBodyProps = {
  readonly sessionId: SessionId
  readonly useTabInfo: () => SidebarRightTabInfoLike
} & PropsLocale<typeof LOCALE_NS>

type HeaderActionProps = PropsRuntime<'conversation.session.header.actions'> & PropsLocale<typeof LOCALE_NS>

function WorkbenchTabBody({
  sessionId,
  useTabInfo,
  engine,
  t,
}: TabBodyProps & { readonly engine: EngineStore }) {
  const { tab } = useTabInfo()
  const bindRefresh = useCallback(
    (refresh: () => void) => tab.actions.bindCommands({ refresh }),
    [tab.actions],
  )
  return (
    <WorkbenchPanel
      sessionId={String(sessionId)}
      visible={tab.visible}
      engine={engine}
      bindRefresh={bindRefresh}
      t={t as WorkbenchTranslate}
    />
  )
}

function LauncherButton({
  sessionId,
  show,
  onOpen,
  t,
}: {
  readonly sessionId: HeaderActionProps['sessionId']
  readonly show: boolean
  readonly onOpen: (sessionId: HeaderActionProps['sessionId']) => void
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
        if (!stopped && !controller.signal.aborted) {
          setActiveCount(getWorkbenchCounts(snapshot).active)
        }
      } catch {
        // Launcher badge degrades quietly if workbench snapshot is temporarily unavailable.
      }
    }

    void poll()
    const timer = window.setInterval(() => {
      void poll()
    }, LAUNCHER_POLL_MS)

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
    <button
      type="button"
      className="agy-wb-launcher"
      onClick={() => onOpen(sessionId)}
      title={label}
      aria-label={label}
      data-agy-workbench-launcher=""
    >
      <GeminiAuroraIcon size={13} />
      <span>{t('workbench.launcherShort')}</span>
      {activeCount > 0 && (
        <span className="agy-wb-launcher-badge">{activeCount}</span>
      )}
    </button>
  )
}

function ProjectedLauncher({
  sessionId,
  useProjection,
  engine,
  onOpen,
  t,
}: {
  readonly sessionId: HeaderActionProps['sessionId']
  readonly useProjection: NonNullable<HeaderActionProps['useProjection']>
  readonly engine: EngineStore
  readonly onOpen: (sessionId: HeaderActionProps['sessionId']) => void
  readonly t: HeaderActionProps['t']
}) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const runtime = useProjection(AGY_PROJECTION_KEY)
  const model = useProjection('modelSelection')
  const swarmEnabled = isSwarmPluginEnabled(snap)
  const sessionFamily = projectedFamily(runtime, model)
  const show = swarmEnabled && snap.family === 'agy-acp' && sessionFamily === 'agy-acp'
  return (
    <LauncherButton
      sessionId={sessionId}
      show={show}
      onOpen={onOpen}
      t={t as WorkbenchTranslate}
    />
  )
}

function UnprojectedLauncher({
  sessionId,
  engine,
  onOpen,
  t,
}: {
  readonly sessionId: HeaderActionProps['sessionId']
  readonly engine: EngineStore
  readonly onOpen: (sessionId: HeaderActionProps['sessionId']) => void
  readonly t: HeaderActionProps['t']
}) {
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const show = isSwarmPluginEnabled(snap) && snap.family === 'agy-acp'
  return (
    <LauncherButton
      sessionId={sessionId}
      show={show}
      onOpen={onOpen}
      t={t as WorkbenchTranslate}
    />
  )
}

export function registerWorkbenchRightSidebar(ctx: Context, engine: EngineStore): void {
  const translate: WorkbenchTranslate =
    typeof ctx.locale?.bind === 'function'
      ? (ctx.locale.bind(LOCALE_NS) as unknown as WorkbenchTranslate)
      : ((key: string) => key)

  const injectOptional = ctx.inject as unknown as (
    deps: readonly string[],
    callback: (scopedCtx: ScopedSidebarRightContext) => void,
  ) => () => void

  injectOptional(['sidebarRight', 'sidebarRightTabs'], (scopedCtx) => {
    const openWorkbench = (sessionId: HeaderActionProps['sessionId']) => {
      const sr = scopedCtx.sidebarRight
      if (sr.mounted.getSnapshot() === sessionId) {
        sr.openTab(WORKBENCH_TAB_KIND)
        return
      }
      if (typeof sr.openTabIn === 'function') {
        sr.openTabIn(sessionId, WORKBENCH_TAB_KIND)
        return
      }
      sr.openTab(WORKBENCH_TAB_KIND)
    }

    scopedCtx.effect(() => {
      let disposeTabType: (() => void) | undefined

      const syncTabType = () => {
        const enabled = isSwarmPluginEnabled(engine.getSnapshot())
        if (enabled && !disposeTabType) {
          disposeTabType = scopedCtx.sidebarRightTabs.register({
            id: WORKBENCH_TAB_ID,
            kind: WORKBENCH_TAB_KIND,
            priority: 'extension',
            keepMounted: true,
            title: () => translate('workbench.tabTitle'),
            guide: [{
              id: 'workbench',
              order: 45,
              title: () => translate('workbench.tabTitle'),
              description: () => translate('workbench.guideDesc'),
            }],
          })
        } else if (!enabled && disposeTabType) {
          disposeTabType()
          disposeTabType = undefined
        }
      }

      const unsubscribe = engine.subscribe(syncTabType)
      syncTabType()

      return () => {
        unsubscribe()
        disposeTabType?.()
        disposeTabType = undefined
      }
    }, 'agy-acp: workbench tab type')

    const dynamicSlots = scopedCtx.slots as unknown as {
      inject(key: string, callback: () => () => void): () => void
      register<P>(
        options: { readonly name: string; readonly key: string; readonly locale: string },
        component: (props: P) => React.ReactNode,
      ): () => void
    }

    scopedCtx.effect(() => dynamicSlots.inject('sidebar.right.pane.tab', () => dynamicSlots.register<TabBodyProps>({
      name: 'sidebar.right.pane.tab',
      key: WORKBENCH_TAB_ID,
      locale: LOCALE_NS,
    }, (props) => (
      <WorkbenchTabBody {...props} engine={engine} />
    ))), 'agy-acp: workbench tab body')

    scopedCtx.effect(() => scopedCtx.slots.inject('conversation.session.header.actions', () => scopedCtx.slots.register({
      name: 'conversation.session.header.actions',
      id: `${PLUGIN_ID}/workbench-launcher`,
      order: 40,
      locale: LOCALE_NS,
    }, (props: HeaderActionProps) => (
      props.useProjection
        ? <ProjectedLauncher sessionId={props.sessionId} useProjection={props.useProjection} engine={engine} onOpen={openWorkbench} t={props.t} />
        : <UnprojectedLauncher sessionId={props.sessionId} engine={engine} onOpen={openWorkbench} t={props.t} />
    ))), 'agy-acp: workbench header launcher')
  })
}
