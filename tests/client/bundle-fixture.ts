/** VM ports: model the public service faces, not the browser layout. */
type Dispose = () => void
type Effect = Dispose | Iterable<Dispose>
type SlotOptions = { name: string; key?: string; id?: string; order?: number; label?: string | (() => string); locale?: string; inject?: (sessionId: string) => Record<string, unknown> }
export type Element = { type: string | ((props: Record<string, unknown>) => unknown) | symbol; props: Record<string, unknown> }

export const status = {
  agyInstalled: true,
  agyPath: '/usr/local/bin/agy',
  agyVersion: '1.5.24',
  versionWarning: null,
  availableAgyModels: [{ id: 'gemini', name: 'Gemini', contextWindow: 1_000_000, efforts: [] }],
  defaultAgySelection: { provider: 'agy-acp', model: 'gemini' },
  defaultDshSelection: { provider: 'deepseek', model: 'dsh-default' },
  strictSingleModelLock: false,
  soulMemoryEnabled: true,
  cordisDefaultEnabled: false,
  presentEnabled: true,
  hideHeroPresetInAgy: true,
  filterSidebarByEngine: false,
  accountRemark: '',
  agySessionIds: [] as string[],
  authStatus: {
    signedIn: true,
    accountEmail: null as string | null,
    tierName: 'Google AI Pro',
    tierId: 'pro',
    quotaGroups: [
      {
        name: 'Gemini',
        buckets: [
          { id: 'gemini-pro', name: 'Gemini Pro (5h)', remainingFraction: 0.72, resetTime: '4h 15m' },
          { id: 'gemini-weekly', name: 'Gemini Weekly (7d)', remainingFraction: 0.15, resetTime: '3d 12h' },
        ],
      },
    ],
    remark: '',
    loginState: 'idle' as const,
    authUrl: null,
    loginError: null,
  },
  submodules: {
    memoryPluginEnabled: true,
    cordisPluginEnabled: true,
    presentPluginEnabled: true,
  },
}

/** Flat `GET /api/agy-acp-themes/status` fixture owned by the `./themes` subpath plugin. */
export const themesStatus = {
  enabled: true,
  dshTheme: 'dsh-native' as const,
  agyTheme: 'gemini-optical' as const,
  activeTheme: 'dsh-native' as const,
  agyAutoLink: true,
  agyAutoTheme: 'gemini-optical' as const,
  manualOverride: false,
  staticVisualMode: false,
  heroAsciiEnabled: true,
  heroAsciiLayout: 'twins-diagonal' as const,
  heroAsciiColorMode: 'mono-tint' as const,
  heroAsciiCellSize: 10 as const,
  heroTitle: '',
  heroBadge: '',
}

export function createThemesStatus(overrides: Partial<typeof themesStatus> = {}) {
  return { ...themesStatus, ...overrides }
}

type FetchMock = (
  path: string,
  init: { method?: string; signal: AbortSignal; body?: string },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

export function createFixture(
  services: Record<string, unknown> = {},
  statusResponse: object = status,
  customFetch?: FetchMock,
) {
  const effects: Dispose[] = []
  const registrations = new Set<{ options: SlotOptions; render: (props: Record<string, unknown>) => unknown }>()
  const dictionaries = new Set<string>()
  const styles = new Set<string>()
  const styleNodes = new Map<string, { identity: string; textContent: string }>()
  const styleContents: string[] = []
  const requests: { method?: string; path: string; signal: AbortSignal; body?: string }[] = []
  const rootAttributes = new Map<string, string>()
  const context = {
    ...services,
    effect(setup: () => Effect) {
      const owned = setup()
      if (typeof owned === 'function') effects.push(owned)
      else effects.push(...owned)
    },
    inject(names: string[], setup: (scope: unknown) => void) {
      if (names.every(name => Object.hasOwn(services, name) || name === 'slots' || name === 'locale')) setup(context)
    },
    slots: {
      inject(_name: string, setup: () => Effect) { context.effect(setup) },
      register(options: SlotOptions, render: (props: Record<string, unknown>) => unknown) {
        const registration = { options, render }
        registrations.add(registration)
        return () => { registrations.delete(registration) }
      },
    },
    locale: {
      register(namespace: string, locale: string) {
        const key = `${namespace}/${locale}`
        dictionaries.add(key)
        return () => { dictionaries.delete(key) }
      },
      bind: () => (key: string) => key,
    },
  }
  const globals = {
    document: {
      createElement() {
        const attributes = new Map<string, string>()
        let text = ''
        return {
          get identity() { return attributes.get('data-plugin-css') ?? '' },
          get textContent() { return text },
          set textContent(value: string) { text = value },
          setAttribute(key: string, value: string) { attributes.set(key, value) },
          remove() { styles.delete(this.identity); styleNodes.delete(this.identity) },
        }
      },
      head: {
        append(node: { identity: string; textContent: string }) {
          styles.add(node.identity)
          styleNodes.set(node.identity, node)
          styleContents.push(node.textContent)
        },
      },
      documentElement: {
        setAttribute: (name: string, value: string) => rootAttributes.set(name, value),
        getAttribute: (name: string) => rootAttributes.get(name),
        removeAttribute: (name: string) => rootAttributes.delete(name),
      },
    },
    async fetch(path: string, init: { method?: string; signal: AbortSignal; body?: string }) {
      requests.push({ method: init.method, path, signal: init.signal, body: init.body })
      if (customFetch) return customFetch(path, init)
      return { ok: path === '/api/agy-acp/status', status: 503, json: async () => statusResponse }
    },
  }
  return {
    context,
    globals,
    registrations,
    dictionaries,
    styles,
    styleNodes,
    styleContents,
    requests,
    rootAttributes,
    stop: () => {
      for (const dispose of effects.reverse()) dispose()
    },
  }
}

export function findElement(tree: unknown, predicate: (element: Element) => boolean): Element | undefined {
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const found = findElement(child, predicate)
      if (found) return found
    }
    return undefined
  }
  if (typeof tree !== 'object' || tree === null || !('props' in tree)) return undefined
  const element = tree as Element
  if (predicate(element)) return element
  return findElement(typeof element.type === 'function' ? element.type(element.props) : element.props.children, predicate)
}

export function findAllElements(tree: unknown, predicate: (element: Element) => boolean, acc: Element[] = []): Element[] {
  if (Array.isArray(tree)) {
    for (const child of tree) findAllElements(child, predicate, acc)
    return acc
  }
  if (typeof tree !== 'object' || tree === null || !('props' in tree)) return acc
  const element = tree as Element
  if (predicate(element)) acc.push(element)
  findAllElements(typeof element.type === 'function' ? element.type(element.props) : element.props.children, predicate, acc)
  return acc
}

function observable<T>(value: T) {
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next: T) {
      value = next
      for (const listener of listeners) listener()
    },
  }
}

export function createNavigation(locked: boolean, nextMain = 'blank') {
  function listing(main: string) {
    const rows = ['source', 'blank', 'unrelated'].map(id => ({ id, blank: id !== 'source' || !locked, retainedBy: { mainView: id === main ? 1 : 0 } }))
    return { byId: Object.fromEntries(rows.map(row => [row.id, row])) }
  }
  const list = observable(listing('source'))
  const sourceProjection = observable({ locked, family: locked ? 'dsh' : null, cordisEnabled: false })
  const targetProjection = observable({ locked: false, family: null, cordisEnabled: false })
  const defaultModel = observable({ next: status.defaultDshSelection })
  const calls: unknown[][] = []
  let attempt: Promise<string> | undefined
  const services = {
    sessions: {
      list,
      binding: (id: string) => ({ sessionId: id, session: { projections: { faceOf: (key: string) =>
        key === 'modelSelection' ? defaultModel : id === 'source' ? sourceProjection : targetProjection } } }),
    },
    workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'project', sessionIds: ['source'] }] }) } },
    uiWorkspace: {
      startSession(id: string) {
        calls.push(['start', id])
        attempt = Promise.resolve('blank')
        void attempt.then(() => { list.set(listing(nextMain)) })
      },
      connectWorkspace(id: string) {
        calls.push(['connect', id])
        if (!attempt) throw new Error('No workspace attempt to join')
        return attempt
      },
    },
    modelDirectories: { directoryFor: (id: string) => ({ select: async (selection: unknown) => {
      calls.push(['select', id, selection]); return { ok: true }
    } }) },
  }
  return { calls, list, services, sourceProjection, defaultModel }
}
