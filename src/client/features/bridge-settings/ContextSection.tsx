/**
 * Context card inside「设置 - Antigravity - 工具&上下文」:
 * 1. Read-only per-`$DSH_HOME` isolation badge (architectural invariant, never a toggle).
 * 2. Single-`.md` file picker anchored under `$DSH_HOME/dsh-agy-acp/`.
 * 3. Unified vertical draggable card list merging local `.md` files and DSH / third-party
 *    plugin contexts, with left 3-bar drag grip and bottom-right `order` indicator.
 *    Always appended strictly after AGY ACP's native system prompt.
 *
 * @module client/features/bridge-settings/ContextSection
 */
import { useEffect, useState } from 'react'
import type {
  BridgeContextItem,
  BridgeContextItemView,
  BridgeFileEntry,
  BridgeStateResponse,
  UpdateBridgeConfigRequest,
} from '../../../shared/bridge-contracts.js'
import { fetchBridgeFiles } from './bridge-api.js'

interface ContextSectionProps {
  readonly state: BridgeStateResponse
  readonly saving: boolean
  readonly onUpdate: (patch: UpdateBridgeConfigRequest) => Promise<boolean>
}

function DragGripIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M3 4.5h10M3 8h10M3 11.5h10" />
    </svg>
  )
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '动态'
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

function toConfigItems(views: readonly BridgeContextItemView[]): BridgeContextItem[] {
  return views.map((v, idx) => {
    const order = idx * 10
    if (v.kind === 'file') {
      return {
        kind: 'file',
        id: v.id,
        enabled: v.enabled,
        order,
        filePath: v.filePath ?? '',
        label: v.title,
      }
    }
    return {
      kind: 'plugin',
      id: v.id,
      enabled: v.enabled,
      order,
      sectionId: v.sectionId ?? v.id,
      adapterId: v.adapterId ?? 'dsh-bridge',
      sourceLabel: v.sourceLabel,
    }
  })
}

export function ContextSection({ state, saving, onUpdate }: ContextSectionProps) {
  const [filePathInput, setFilePathInput] = useState('')
  const [dirEntries, setDirEntries] = useState<readonly BridgeFileEntry[]>([])
  const [dragId, setDragId] = useState<string | null>(null)
  const [inputError, setInputError] = useState<string | null>(null)

  useEffect(() => {
    void fetchBridgeFiles(state.defaultContextDir)
      .then((res) => setDirEntries(res.entries.filter((e) => e.kind === 'file')))
      .catch(() => setDirEntries([]))
  }, [state.defaultContextDir])

  const commitItems = (nextViews: readonly BridgeContextItemView[]) => {
    void onUpdate({ context: { items: toConfigItems(nextViews) } })
  }

  const addMarkdownFile = async (rawPath: string) => {
    const trimmed = rawPath.trim()
    if (!trimmed) return
    if (!/\.md$/i.test(trimmed)) {
      setInputError('单个条目仅支持选择单个 .md 文件')
      return
    }
    setInputError(null)
    const id = `file:${Date.now().toString(36)}`
    const nextOrder = state.contextItems.length * 10
    const existing = toConfigItems(state.contextItems)
    const nextItems: BridgeContextItem[] = [
      ...existing,
      { kind: 'file', id, enabled: true, order: nextOrder, filePath: trimmed },
    ]
    const ok = await onUpdate({ context: { items: nextItems } })
    if (ok) setFilePathInput('')
  }

  const moveItem = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || toIdx >= state.contextItems.length) return
    const next = [...state.contextItems]
    const [moved] = next.splice(fromIdx, 1)
    if (!moved) return
    next.splice(toIdx, 0, moved)
    commitItems(next)
  }

  return (
    <section className="agy-acp-settings-card" data-agy-card="bridge-context">
      <div className="agy-acp-settings-card-head">
        <div className="agy-acp-settings-card-title-group">
          <h3 className="agy-acp-settings-card-title">上下文</h3>
          <span className="agy-acp-pill" data-tone="info">per-$DSH_HOME 强隔离</span>
          <span className="agy-acp-pill" data-tone="muted">默认不早于 AGY 系统提示词</span>
        </div>
        <span className="agy-acp-settings-desc">静态文件占用：{formatBytes(state.totalContextBytes)}</span>
      </div>

      {/* 1. per-$DSH_HOME 硬隔离只读锚点（非开关） */}
      <div className="agy-acp-settings-desc" style={{ marginBottom: 10 }}>
        当前实例隔离根：<code>{state.dshHome}</code> · 默认目录：<code>{state.defaultContextDir}</code>
      </div>

      {/* 2. 单 .md 文件添加栏 */}
      <div className="agy-acp-bridge-add-row" style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <input
          type="text"
          className="agy-acp-settings-input"
          style={{ flex: 1, minWidth: 220 }}
          placeholder="输入单个 .md 文件路径（相对路径默认锚定 $DSH_HOME/dsh-agy-acp/）"
          value={filePathInput}
          disabled={saving}
          onChange={(e) => { setFilePathInput(e.target.value); setInputError(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter') void addMarkdownFile(filePathInput) }}
        />
        <button
          type="button"
          className="agy-acp-btn agy-acp-btn-sm"
          data-variant="primary"
          disabled={saving || !filePathInput.trim()}
          onClick={() => { void addMarkdownFile(filePathInput) }}
        >
          添加 .md
        </button>
        {dirEntries.length > 0 && (
          <select
            className="agy-acp-settings-select"
            aria-label="从默认目录选择 .md 文件"
            disabled={saving}
            value=""
            onChange={(e) => { if (e.target.value) void addMarkdownFile(e.target.value) }}
          >
            <option value="">从 dsh-agy-acp/ 快选...</option>
            {dirEntries.map((entry) => (
              <option key={entry.path} value={entry.path}>{entry.name}</option>
            ))}
          </select>
        )}
      </div>
      {inputError && <div className="agy-acp-banner-error" role="alert" style={{ marginBottom: 8 }}>{inputError}</div>}

      {/* 3. 纵列可拖拽卡片：融合本地 .md 与 DSH/第三方插件上下文 */}
      <div className="agy-acp-bridge-context-list" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {state.contextItems.map((item, idx) => (
          <div
            key={item.id}
            draggable={!saving}
            onDragStart={() => setDragId(item.id)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              if (!dragId) return
              const fromIdx = state.contextItems.findIndex((x) => x.id === dragId)
              setDragId(null)
              moveItem(fromIdx, idx)
            }}
            onDragEnd={() => setDragId(null)}
            data-bridge-context-item={item.id}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '10px 12px',
              borderRadius: 10,
              border: '1px solid var(--dsh-border-subtle, rgba(128,128,128,0.22))',
              opacity: item.enabled ? 1 : 0.58,
              position: 'relative',
            }}
          >
            <span
              className="agy-acp-drag-grip"
              title="拖拽调整 order 顺序"
              style={{ cursor: 'grab', display: 'inline-flex', opacity: 0.7 }}
            >
              <DragGripIcon />
            </span>

            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="agy-acp-settings-label-row">
                <span className="agy-acp-settings-label">{item.title}</span>
                <span className="agy-acp-pill" data-tone={item.kind === 'file' ? 'info' : 'muted'}>
                  {item.sourceLabel}
                </span>
                {item.status === 'missing' && <span className="agy-acp-pill" data-tone="danger">文件缺失</span>}
                {item.status === 'error' && <span className="agy-acp-pill" data-tone="danger">{item.error || '异常'}</span>}
                {item.status === 'inactive' && <span className="agy-acp-pill" data-tone="muted">未激活</span>}
              </div>
              <div className="agy-acp-settings-desc" style={{ marginTop: 2 }}>
                {item.filePath ? <code>{item.filePath}</code> : `段落标识：${item.sectionId}`}
                {' · '}
                {formatBytes(item.byteSize)}
              </div>
            </div>

            <div className="agy-acp-settings-control">
              <button
                type="button"
                className="agy-acp-btn agy-acp-btn-sm"
                data-variant="secondary"
                disabled={saving || idx === 0}
                aria-label="上移"
                onClick={() => moveItem(idx, idx - 1)}
              >↑</button>
              <button
                type="button"
                className="agy-acp-btn agy-acp-btn-sm"
                data-variant="secondary"
                disabled={saving || idx === state.contextItems.length - 1}
                aria-label="下移"
                onClick={() => moveItem(idx, idx + 1)}
              >↓</button>
              {item.kind === 'file' && (
                <button
                  type="button"
                  className="agy-acp-btn agy-acp-btn-sm"
                  data-variant="secondary"
                  disabled={saving}
                  onClick={() => commitItems(state.contextItems.filter((x) => x.id !== item.id))}
                >移除</button>
              )}
              <label className="agy-acp-switch">
                <input
                  type="checkbox"
                  role="switch"
                  className="agy-acp-switch-input"
                  checked={Boolean(item.enabled)}
                  disabled={saving}
                  aria-label={item.title}
                  onChange={() => {
                    const next = state.contextItems.map((x) => (x.id === item.id ? { ...x, enabled: !x.enabled } : x))
                    commitItems(next)
                  }}
                />
                <span className="agy-acp-switch-track" aria-hidden="true">
                  <span className="agy-acp-switch-thumb" />
                </span>
              </label>
            </div>

            <span
              data-bridge-order={item.order}
              style={{
                position: 'absolute',
                right: 10,
                bottom: 3,
                fontSize: 10,
                opacity: 0.6,
                fontFamily: 'monospace',
              }}
            >
              order: {item.order}
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}
