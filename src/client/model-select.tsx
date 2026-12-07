import React, { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import {
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconCloseFillRegular,
  IconSearchOutlineRegular,
  Input,
  Menu,
  MenuGroup,
  MenuSurface,
  observeStickyMenuGroups,
} from '@deepseek-ai/dsh-client-ui-primitives';
import {
  IconModelAutoRegular,
  IconModelFixedRegular,
  IconModelInheritRegular,
} from './ui-kit/icons.js';

export interface ModelEffortOption {
  id: string;
  name: string;
  description?: string;
}

export interface ModelCatalogItem {
  id: string;
  name: string;
  description?: string;
  reasoning?: {
    efforts: ModelEffortOption[];
    defaultEffort?: string;
  };
}

export interface ModelProviderGroup {
  id: string;
  name: string;
  models: ModelCatalogItem[];
}

export function normalizeModelGroups(raw: unknown): ModelProviderGroup[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as any).groups) ? (raw as any).groups : []);
  const groups: ModelProviderGroup[] = [];
  for (const entry of list as any[]) {
    const id = typeof entry?.id === 'string' ? entry.id : '';
    const name = typeof entry?.name === 'string' && entry.name.trim() ? entry.name.trim() : id;
    const rawModels = Array.isArray(entry?.models) ? entry.models : [];
    const models: ModelCatalogItem[] = [];
    for (const m of rawModels) {
      const mid = typeof m?.id === 'string' ? m.id : '';
      if (!mid) continue;
      const mname = typeof m?.name === 'string' && m.name.trim() ? m.name.trim() : mid;
      const efforts: ModelEffortOption[] = Array.isArray(m?.reasoning?.efforts)
        ? m.reasoning.efforts
            .filter((e: any) => typeof e?.id === 'string' && e.id)
            .map((e: any) => ({
              id: e.id,
              name: typeof e?.name === 'string' && e.name.trim() ? e.name.trim() : e.id,
              ...(typeof e?.description === 'string' ? { description: e.description } : {}),
            }))
        : [];
      models.push({
        id: mid,
        name: mname,
        ...(typeof m?.description === 'string' ? { description: m.description } : {}),
        ...(efforts.length > 0
          ? {
              reasoning: {
                efforts,
                ...(typeof m?.reasoning?.defaultEffort === 'string' ? { defaultEffort: m.reasoning.defaultEffort } : {}),
              },
            }
          : {}),
      });
    }
    if (id && models.length > 0) {
      groups.push({ id, name, models });
    }
  }
  return groups;
}

export async function loadModelCatalog(
  loadRpc: (signal?: AbortSignal) => Promise<unknown>,
  ctx?: any,
  signal?: AbortSignal,
): Promise<ModelProviderGroup[]> {
  try {
    const raw = await loadRpc(signal);
    const groups = normalizeModelGroups(raw);
    if (groups.length > 0) return groups;
  } catch {
    // Fall through to DSH native session.modelCatalog if available.
  }
  if (signal?.aborted) return [];
  try {
    const remote = (typeof ctx?.get === 'function' ? ctx.get('remote') : undefined) ?? ctx?.remote;
    if (typeof remote?.session?.modelCatalog === 'function') {
      const response = await remote.session.modelCatalog();
      const catalog = response && typeof response === 'object' && 'value' in response ? response.value : response;
      return normalizeModelGroups(catalog);
    }
  } catch {
    // Catalog is optional.
  }
  return [];
}

function splitModelValue(value: string): { base: string; effort: string } {
  const trimmed = value.trim();
  if (!trimmed) return { base: '', effort: '' };
  const idx = trimmed.indexOf('$');
  if (idx < 0) return { base: trimmed, effort: '' };
  return { base: trimmed.slice(0, idx), effort: trimmed.slice(idx + 1) };
}

function joinModelValue(base: string, effort: string): string {
  if (!base) return '';
  return effort ? `${base}$${effort}` : base;
}

export function matchesModelQuery(query: string, ...fields: Array<string | undefined>): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = fields.filter(Boolean).join(' ').toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function filterModelGroups(
  groups: readonly ModelProviderGroup[],
  query: string,
  extraTextByCanonical?: Readonly<Record<string, string | undefined>>,
): ModelProviderGroup[] {
  const trimmed = query.trim();
  if (!trimmed) return [...groups];
  const filtered: ModelProviderGroup[] = [];
  for (const group of groups) {
    const models = group.models.filter((model) => {
      const canonical = `${group.id}/${model.id}`;
      return matchesModelQuery(
        trimmed,
        group.id,
        group.name,
        model.id,
        model.name,
        canonical,
        model.description,
        extraTextByCanonical?.[canonical],
      );
    });
    if (models.length > 0) {
      filtered.push({ ...group, models });
    }
  }
  return filtered;
}

export interface WorkflowModelSpecialOption {
  value: string;
  label: string;
  description?: string;
}

export interface WorkflowModelSelectProps {
  ariaLabel: string;
  effortLabel?: string;
  value: string;
  groups: readonly ModelProviderGroup[];
  inheritLabel: string;
  autoOption?: WorkflowModelSpecialOption;
  searchPlaceholder?: string;
  searchClearLabel?: string;
  searchEmptyLabel?: string;
  disabled?: boolean;
  className?: string;
  testId?: string;
  onChange: (nextValue: string) => void;
}

/**
 * Grouped model selector built on `@deepseek-ai/dsh-client-ui-primitives`
 * (`MenuSurface`, `MenuGroup`, `Input`, `Menu`, and official DSH icons).
 */
export function WorkflowModelSelect({
  ariaLabel,
  effortLabel,
  value,
  groups,
  inheritLabel,
  autoOption,
  searchPlaceholder = 'Search models…',
  searchClearLabel = 'Clear search',
  searchEmptyLabel = 'No matching models',
  disabled = false,
  className = '',
  testId,
  onChange,
}: WorkflowModelSelectProps) {
  const [open, setOpen] = useState(false);
  const [effortOpen, setEffortOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const groupsRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const reactId = useId();
  const anchorName = `--dwf-model-${reactId.replaceAll(':', '')}`;
  const anchorStyle = { '--dwf-model-anchor': anchorName } as CSSProperties;

  const { base, effort } = splitModelValue(value);
  const isAuto = Boolean(autoOption && base.toLowerCase() === autoOption.value.toLowerCase());

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const focusTimer = setTimeout(() => searchInputRef.current?.focus(), 0);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const filteredGroups = useMemo(() => filterModelGroups(groups, query), [groups, query]);
  const showInherit = matchesModelQuery(query, inheritLabel);
  const showAuto = Boolean(
    autoOption && matchesModelQuery(query, autoOption.label, autoOption.description, autoOption.value),
  );
  const showCustomBase = Boolean(
    base
      && !isAuto
      && !groups.some((g) => g.models.some((m) => `${g.id}/${m.id}` === base || m.id === base))
      && matchesModelQuery(query, base),
  );
  const hasAnyOption = showInherit || showAuto || filteredGroups.length > 0 || showCustomBase;

  useEffect(() => {
    if (!open || !groupsRef.current) return;
    return observeStickyMenuGroups(groupsRef.current);
  }, [open, filteredGroups]);

  const matched = useMemo(() => {
    if (!base || isAuto) return undefined;
    for (const group of groups) {
      for (const model of group.models) {
        const canonical = `${group.id}/${model.id}`;
        if (base === canonical || base === model.id) {
          return { group, model, canonical };
        }
      }
    }
    return undefined;
  }, [base, groups, isAuto]);

  const efforts = matched?.model.reasoning?.efforts ?? [];
  const activeEffort = effort || matched?.model.reasoning?.defaultEffort || '';
  const activeEffortName = efforts.find((item) => item.id === activeEffort)?.name ?? activeEffort;
  const triggerText = !base
    ? inheritLabel
    : isAuto
      ? autoOption!.label
      : matched
        ? matched.model.name
        : base;
  const triggerSub = matched ? matched.group.name : undefined;
  const triggerTitle = !base
    ? inheritLabel
    : isAuto
      ? (autoOption!.description || autoOption!.label)
      : value;

  const selectAndClose = (nextValue: string) => {
    setOpen(false);
    if (nextValue !== value) onChange(nextValue);
    queueMicrotask(() => triggerRef.current?.focus());
  };

  return (
    <div className={`dwf-model-select-wrap ${className}`.trim()} data-testid={testId} ref={rootRef}>
      <div className="dwf-model-select-row">
        <div className="dwf-model-select-main">
          <button
            aria-controls={open ? `${reactId}-menu` : undefined}
            aria-expanded={open}
            aria-haspopup="menu"
            aria-label={ariaLabel}
            className="dwf-model-trigger"
            disabled={disabled}
            onClick={() => setOpen((current) => !current)}
            ref={triggerRef}
            style={anchorStyle}
            title={triggerTitle}
            type="button"
          >
            <span className="dwf-model-trigger-copy">
              <span aria-hidden="true" className="dwf-model-trigger-ic">
                {!base ? (
                  <IconModelInheritRegular size={14} />
                ) : isAuto ? (
                  <IconModelAutoRegular size={14} />
                ) : (
                  <IconModelFixedRegular size={14} />
                )}
              </span>
              <span className="dwf-model-trigger-name">{triggerText}</span>
              {triggerSub ? <span className="dwf-model-trigger-sub">{triggerSub}</span> : null}
            </span>
            <IconChevronDownOutlineRegular className={`dwf-select-chevron ${open ? 'is-open' : ''}`.trim()} size={14} />
          </button>

          {open && typeof document !== 'undefined' ? createPortal(
            <MenuSurface
              aria-label={ariaLabel}
              className="dwf-model-surface"
              id={`${reactId}-menu`}
              ref={menuRef}
              role="group"
              style={anchorStyle}
            >
              <div className="dwf-model-search-row" data-testid={testId ? `${testId}-search` : 'workflow-model-search'}>
                <Input
                  aria-label={searchPlaceholder}
                  className={`dwf-model-search-field ${query ? 'has-query' : ''}`.trim()}
                  data-testid={testId ? `${testId}-search-input` : 'workflow-model-search-input'}
                  disabled={disabled}
                  icon={<IconSearchOutlineRegular size={14} />}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.stopPropagation();
                      if (query) setQuery('');
                      else {
                        setOpen(false);
                        triggerRef.current?.focus();
                      }
                    }
                  }}
                  placeholder={searchPlaceholder}
                  ref={searchInputRef}
                  role="searchbox"
                  type="text"
                  value={query}
                />
                {query ? (
                  <button
                    aria-label={searchClearLabel}
                    className="dwf-model-search-clear"
                    onClick={() => {
                      setQuery('');
                      searchInputRef.current?.focus();
                    }}
                    type="button"
                  >
                    <IconCloseFillRegular size={14} />
                  </button>
                ) : null}
              </div>

              <div
                aria-label={ariaLabel}
                className="dwf-model-list scrollable"
                ref={groupsRef}
                role="menu"
              >
                {showInherit ? (
                  <button
                    aria-checked={!base}
                    className={`dwf-model-option ${!base ? 'is-active' : ''}`.trim()}
                    disabled={disabled}
                    onClick={() => selectAndClose('')}
                    role="menuitemradio"
                    type="button"
                  >
                    <span aria-hidden="true" className="dwf-model-option-ic">
                      <IconModelInheritRegular size={14} />
                    </span>
                    <span className="dwf-model-option-copy">
                      <span className="dwf-model-option-name">{inheritLabel}</span>
                    </span>
                    <span aria-hidden="true" className="dwf-model-option-check">
                      {!base ? <IconCheckOutlineRegular size={14} /> : null}
                    </span>
                  </button>
                ) : null}

                {autoOption && showAuto ? (
                  <button
                    aria-checked={isAuto}
                    className={`dwf-model-option ${isAuto ? 'is-active' : ''}`.trim()}
                    data-testid={testId ? `${testId}-auto` : undefined}
                    disabled={disabled}
                    onClick={() => selectAndClose(autoOption.value)}
                    role="menuitemradio"
                    type="button"
                  >
                    <span aria-hidden="true" className="dwf-model-option-ic">
                      <IconModelAutoRegular size={14} />
                    </span>
                    <span className="dwf-model-option-copy">
                      <span className="dwf-model-option-name">{autoOption.label}</span>
                      {autoOption.description ? (
                        <span className="dwf-model-option-desc">{autoOption.description}</span>
                      ) : null}
                    </span>
                    <span aria-hidden="true" className="dwf-model-option-check">
                      {isAuto ? <IconCheckOutlineRegular size={14} /> : null}
                    </span>
                  </button>
                ) : null}

                {filteredGroups.map((group) => (
                  <MenuGroup key={group.id} label={group.name}>
                    {group.models.map((model) => {
                      const canonical = `${group.id}/${model.id}`;
                      const active = base === canonical || (matched?.canonical === canonical);
                      return (
                        <button
                          aria-checked={active}
                          className={`dwf-model-option ${active ? 'is-active' : ''}`.trim()}
                          disabled={disabled}
                          key={canonical}
                          onClick={() => {
                            const nextEffort = model.reasoning?.defaultEffort ?? '';
                            selectAndClose(joinModelValue(canonical, nextEffort));
                          }}
                          role="menuitemradio"
                          title={model.name}
                          type="button"
                        >
                          <span className="dwf-model-option-copy">
                            <span className="dwf-model-option-name">{model.name}</span>
                            {model.name !== model.id ? (
                              <span className="dwf-model-option-id dwf-mono">{model.id}</span>
                            ) : null}
                          </span>
                          <span aria-hidden="true" className="dwf-model-option-check">
                            {active ? <IconCheckOutlineRegular size={14} /> : null}
                          </span>
                        </button>
                      );
                    })}
                  </MenuGroup>
                ))}

                {base && !isAuto && !matched && showCustomBase ? (
                  <button
                    aria-checked
                    className="dwf-model-option is-active"
                    disabled={disabled}
                    onClick={() => setOpen(false)}
                    role="menuitemradio"
                    type="button"
                  >
                    <span className="dwf-model-option-copy">
                      <span className="dwf-model-option-name dwf-mono">{base}</span>
                    </span>
                    <span aria-hidden="true" className="dwf-model-option-check">
                      <IconCheckOutlineRegular size={14} />
                    </span>
                  </button>
                ) : null}

                {!hasAnyOption ? (
                  <div
                    className="dwf-model-empty"
                    data-testid={testId ? `${testId}-search-empty` : 'workflow-model-search-empty'}
                    role="status"
                  >
                    {searchEmptyLabel}
                  </div>
                ) : null}
              </div>
            </MenuSurface>,
            document.body,
          ) : null}
        </div>

        {matched && efforts.length > 0 ? (
          <Menu
            align="end"
            anchor={
              <button
                aria-expanded={effortOpen}
                aria-haspopup="menu"
                aria-label={effortLabel ? `${ariaLabel} · ${effortLabel}` : ariaLabel}
                className="dwf-model-effort"
                disabled={disabled}
                onClick={() => setEffortOpen((current) => !current)}
                type="button"
              >
                <span className="dwf-model-effort-label">{activeEffortName}</span>
                <IconChevronDownOutlineRegular size={12} />
              </button>
            }
            items={efforts.map((item) => ({ id: item.id, label: item.name }))}
            onClose={() => setEffortOpen(false)}
            onSelect={(nextEffort) => {
              setEffortOpen(false);
              onChange(joinModelValue(matched.canonical, nextEffort));
            }}
            open={effortOpen}
            portal
            selectedId={activeEffort}
          />
        ) : null}
      </div>
    </div>
  );
}
