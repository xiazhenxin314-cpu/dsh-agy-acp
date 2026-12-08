/**
 * Two-level menu panes (`root` -> `model` / `effort`) and vector icons for `AgyModelPicker`.
 *
 * @module client/features/model-selector/AgyModelMenu
 */
import type { CSSProperties, MutableRefObject, RefObject } from 'react'
import type { AgyAdvertisedModel } from '../../../shared/contracts.js'
import type { AgyTranslate } from '../../messages.js'
import type { AgyModelGroup } from './helpers.js'
import { AgyModelLabel, type SafeModelLabelComponent } from './ModelLabelBridge.js'

export type PickerPane = 'root' | 'model' | 'effort'
export type ModelSourceTab = 'agy' | 'dsh'

export function ChevronDownIcon() {
  return (
    <svg className="agy-acp-model-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 4.5 6 7.5 9 4.5" />
    </svg>
  )
}

function ChevronRightIcon() {
  return (
    <svg className="agy-acp-model-cell-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 3 7.5 6 4.5 9" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.8 7.3 5.7 10.2 11.2 4.2" />
    </svg>
  )
}

function ClearIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M3.5 3.5 8.5 8.5M8.5 3.5 3.5 8.5" />
    </svg>
  )
}

export interface AgyModelMenuProps {
  readonly id: string
  readonly pane: PickerPane
  readonly menuRef: RefObject<HTMLDivElement | null>
  readonly searchRef: RefObject<HTMLInputElement | null>
  readonly itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>
  readonly anchorCss: CSSProperties
  readonly t: AgyTranslate
  readonly switching: boolean
  readonly inactive: boolean
  readonly modelsCount: number
  readonly showSourceTabs?: boolean
  readonly sourceTab?: ModelSourceTab
  readonly onSourceTabChange?: (next: ModelSourceTab) => void
  readonly showSearch: boolean
  readonly query: string
  readonly onQueryChange: (next: string) => void
  readonly groupedModels: readonly AgyModelGroup[]
  readonly activeModel?: AgyAdvertisedModel
  readonly displayModelName: string
  readonly activeModelIndex: number
  readonly onHighlight: (index: number) => void
  readonly efforts: readonly { readonly id: string; readonly name: string }[]
  readonly activeEffort?: { readonly id: string; readonly name: string }
  readonly labelComponent?: SafeModelLabelComponent
  readonly errorKey?: string
  readonly onDrill: (next: 'model' | 'effort') => void
  readonly onPickModel: (model: AgyAdvertisedModel) => void
  readonly onPickEffort: (effortId: string) => void
}

export function AgyModelMenu({
  id, pane, menuRef, searchRef, itemRefs, anchorCss, t, switching, inactive,
  modelsCount, showSourceTabs, sourceTab = 'agy', onSourceTabChange, showSearch, query, onQueryChange, groupedModels, activeModel,
  displayModelName, activeModelIndex, onHighlight, efforts, activeEffort,
  labelComponent, errorKey, onDrill, onPickModel, onPickEffort,
}: AgyModelMenuProps) {
  itemRefs.current = []
  let refCursor = 0
  let modelIndex = 0
  const nextItemRef = () => {
    const at = refCursor++
    return (node: HTMLButtonElement | null) => { itemRefs.current[at] = node }
  }

  return (
    <div
      ref={menuRef}
      id={`${id}-menu`}
      className={`agy-acp-model-menu${pane === 'root' ? ' agy-acp-model-menu--root' : ''}`}
      data-agy-model-menu="true"
      data-pane={pane}
      role={pane === 'model' ? 'group' : 'menu'}
      aria-label={t('model.menuAgy')}
      aria-busy={switching}
      style={anchorCss}
    >
      <div className="agy-acp-model-menu-material" aria-hidden="true" />
      {pane === 'root' && (
        <>
          <button
            ref={nextItemRef()}
            type="button"
            role="menuitem"
            className="agy-acp-model-cell"
            data-pane-trigger="model"
            disabled={inactive}
            onClick={() => onDrill('model')}
          >
            <span className="agy-acp-model-cell-label">{t('model.rowModel')}</span>
            <span className="agy-acp-model-cell-value">
              {activeModel
                ? <AgyModelLabel model={activeModel} placement="menu" selected labelComponent={labelComponent} />
                : displayModelName}
            </span>
            <ChevronRightIcon />
          </button>
          {efforts.length > 0 && activeModel && (
            <button
              ref={nextItemRef()}
              type="button"
              role="menuitem"
              className="agy-acp-model-cell"
              data-pane-trigger="effort"
              disabled={inactive}
              onClick={() => onDrill('effort')}
            >
              <span className="agy-acp-model-cell-label">{t('model.rowEffort')}</span>
              <span className="agy-acp-model-cell-value">{activeEffort?.name ?? t('model.effortDefault')}</span>
              <ChevronRightIcon />
            </button>
          )}
        </>
      )}

      {pane === 'model' && (
        <>
          {showSourceTabs && onSourceTabChange && (
            <div className="agy-acp-model-source-tabs" role="tablist" aria-label={t('model.sourceTabsLabel')}>
              <button
                type="button"
                role="tab"
                className="agy-acp-model-source-tab"
                data-source-tab="agy"
                aria-selected={sourceTab === 'agy'}
                data-active={sourceTab === 'agy' ? 'true' : undefined}
                disabled={inactive}
                onClick={() => onSourceTabChange('agy')}
              >{t('model.sourceTabAgy')}</button>
              <button
                type="button"
                role="tab"
                className="agy-acp-model-source-tab"
                data-source-tab="dsh"
                aria-selected={sourceTab === 'dsh'}
                data-active={sourceTab === 'dsh' ? 'true' : undefined}
                disabled={inactive}
                onClick={() => onSourceTabChange('dsh')}
              >{t('model.sourceTabDsh')}</button>
            </div>
          )}
          {showSearch && (
            <div className="agy-acp-model-search-row">
              <input
                ref={searchRef}
                type="text"
                role="searchbox"
                className={`agy-acp-model-search${query ? ' agy-acp-model-search--with-query' : ''}`}
                value={query}
                readOnly={inactive}
                placeholder={t('model.searchPlaceholder')}
                aria-label={t('model.searchPlaceholder')}
                aria-controls={`${id}-models`}
                aria-activedescendant={activeModelIndex < 0 ? undefined : `${id}-model-${activeModelIndex}`}
                onChange={(e) => onQueryChange(e.currentTarget.value)}
              />
              {query !== '' && (
                <button
                  type="button"
                  className="agy-acp-model-search-clear"
                  aria-label={t('model.searchClear')}
                  disabled={inactive}
                  onClick={() => {
                    onQueryChange('')
                    searchRef.current?.focus({ preventScroll: true })
                  }}
                >
                  <ClearIcon />
                </button>
              )}
            </div>
          )}
          <div
            id={`${id}-models`}
            className="agy-acp-model-groups scrollable"
            role="menu"
            aria-label={t('model.rowModel')}
            hidden={groupedModels.length === 0}
          >
            {groupedModels.map((group) => (
              <div key={group.id} className="agy-acp-model-group" role="group" aria-label={group.label}>
                <div className="agy-acp-model-group-heading">{group.label}</div>
                {group.models.map((model) => {
                  const idx = modelIndex++
                  const selected = model.id === activeModel?.id
                  const highlighted = idx === activeModelIndex
                  return (
                    <button
                      key={model.id}
                      ref={nextItemRef()}
                      id={`${id}-model-${idx}`}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      tabIndex={showSearch ? -1 : 0}
                      data-model-id={model.id}
                      data-highlighted={highlighted ? '' : undefined}
                      className="agy-acp-model-option"
                      title={model.name}
                      disabled={inactive}
                      onFocus={() => onHighlight(idx)}
                      onMouseMove={inactive || highlighted ? undefined : () => {
                        if (showSearch) onHighlight(idx)
                        else itemRefs.current[idx]?.focus({ preventScroll: true })
                      }}
                      onClick={() => onPickModel(model)}
                    >
                      <span className="agy-acp-model-option-copy">
                        <span className="agy-acp-model-option-name">
                          <AgyModelLabel model={model} placement="option" selected={selected} labelComponent={labelComponent} />
                        </span>
                      </span>
                      <span className="agy-acp-model-check">{selected ? <CheckIcon /> : null}</span>
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
          {groupedModels.length === 0 && (
            <div className="agy-acp-model-empty" role="status">
              {t(modelsCount === 0 ? 'model.empty' : 'model.noResults')}
            </div>
          )}
        </>
      )}

      {pane === 'effort' && (
        <div className="agy-acp-model-groups scrollable">
          {efforts.length === 0 ? (
            <div className="agy-acp-model-empty">{t('model.noEfforts')}</div>
          ) : (
            efforts.map((effort) => {
              const selected = effort.id === activeEffort?.id
              return (
                <button
                  key={effort.id}
                  ref={nextItemRef()}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  data-effort-id={effort.id}
                  className="agy-acp-model-option"
                  disabled={inactive}
                  onClick={() => onPickEffort(effort.id)}
                >
                  <span className="agy-acp-model-option-copy">
                    <span className="agy-acp-model-option-name">{effort.name}</span>
                  </span>
                  <span className="agy-acp-model-check">{selected ? <CheckIcon /> : null}</span>
                </button>
              )
            })
          )}
        </div>
      )}

      {errorKey && (
        <div role="status" className="agy-acp-model-error">{t(errorKey as Parameters<AgyTranslate>[0])}</div>
      )}
    </div>
  )
}
