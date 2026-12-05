import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Cpu, Search, Sparkles, X } from 'lucide-react';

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
 * Grouped model selector: searchable popover with "Follow session model" leading option +
 * optional "auto" mode + provider-grouped selectable models + optional inline reasoning effort
 * selector when the chosen model exposes reasoning efforts.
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
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const { base, effort } = splitModelValue(value);
  const isAuto = Boolean(autoOption && base.toLowerCase() === autoOption.value.toLowerCase());

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const focusTimer = setTimeout(() => searchInputRef.current?.focus(), 0);
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const filteredGroups = useMemo(() => filterModelGroups(groups, query), [groups, query]);
  const showInherit = matchesModelQuery(query, inheritLabel);
  const showAuto = Boolean(
    autoOption && matchesModelQuery(query, autoOption.label, autoOption.description, autoOption.value),
  );
  const showCustomBase = Boolean(base && !isAuto && !groups.some((g) => g.models.some((m) => `${g.id}/${m.id}` === base || m.id === base)) && matchesModelQuery(query, base));
  const hasAnyOption = showInherit || showAuto || filteredGroups.length > 0 || showCustomBase;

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

  return (
    <div className={`dwf-model-select-wrap ${className}`.trim()} data-testid={testId} ref={rootRef}>
      <div className="dwf-model-select-row">
        <div className="dwf-model-select-main">
          <button
            aria-expanded={open}
            aria-haspopup="listbox"
            aria-label={ariaLabel}
            className="dwf-model-trigger"
            disabled={disabled}
            onClick={() => setOpen((current) => !current)}
            title={triggerTitle}
            type="button"
          >
            <span className="dwf-model-trigger-copy">
              {isAuto
                ? <Sparkles aria-hidden="true" className="dwf-model-trigger-ic" size={13} />
                : <Cpu aria-hidden="true" className="dwf-model-trigger-ic" size={13} />}
              <span className="dwf-model-trigger-name">{triggerText}</span>
              {triggerSub ? <span className="dwf-model-trigger-sub">{triggerSub}</span> : null}
            </span>
            <ChevronDown aria-hidden="true" className="dwf-select-chevron" size={14} />
          </button>

          <div
            aria-label={ariaLabel}
            className="dwf-model-popover"
            hidden={!open}
          >
            <div className="dwf-model-search" data-testid={testId ? `${testId}-search` : 'workflow-model-search'}>
              <Search aria-hidden="true" className="dwf-model-search-ic" size={13} />
              <input
                aria-label={searchPlaceholder}
                className="dwf-model-search-input"
                data-testid={testId ? `${testId}-search-input` : 'workflow-model-search-input'}
                disabled={disabled}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.stopPropagation();
                    if (query) setQuery('');
                    else setOpen(false);
                  }
                }}
                placeholder={searchPlaceholder}
                ref={searchInputRef}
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
                  <X size={12} />
                </button>
              ) : null}
            </div>

            <div className="dwf-model-list" role="listbox" aria-label={ariaLabel}>
              {showInherit ? (
                <button
                  aria-selected={!base}
                  className={`dwf-model-option ${!base ? 'is-active' : ''}`.trim()}
                  disabled={disabled}
                  onClick={() => {
                    setOpen(false);
                    if (value !== '') onChange('');
                  }}
                  role="option"
                  type="button"
                >
                  <span className="dwf-model-option-copy">
                    <span className="dwf-model-option-name">{inheritLabel}</span>
                  </span>
                  {!base ? <Check aria-hidden="true" className="dwf-model-option-check" size={13} /> : null}
                </button>
              ) : null}

              {autoOption && showAuto ? (
                <button
                  aria-selected={isAuto}
                  className={`dwf-model-option ${isAuto ? 'is-active' : ''}`.trim()}
                  data-testid={testId ? `${testId}-auto` : undefined}
                  disabled={disabled}
                  onClick={() => {
                    setOpen(false);
                    if (!isAuto) onChange(autoOption.value);
                  }}
                  role="option"
                  type="button"
                >
                  <span className="dwf-model-option-copy">
                    <span className="dwf-model-option-name">{autoOption.label}</span>
                    {autoOption.description ? (
                      <span className="dwf-model-option-desc">{autoOption.description}</span>
                    ) : null}
                  </span>
                  {isAuto ? <Check aria-hidden="true" className="dwf-model-option-check" size={13} /> : null}
                </button>
              ) : null}

              {filteredGroups.map((group) => (
                <div className="dwf-model-group" key={group.id}>
                  <div className="dwf-model-group-label">{group.name}</div>
                  {group.models.map((model) => {
                    const canonical = `${group.id}/${model.id}`;
                    const active = base === canonical || (matched?.canonical === canonical);
                    return (
                      <button
                        aria-selected={active}
                        className={`dwf-model-option ${active ? 'is-active' : ''}`.trim()}
                        disabled={disabled}
                        key={canonical}
                        onClick={() => {
                          setOpen(false);
                          const nextEffort = model.reasoning?.defaultEffort ?? '';
                          onChange(joinModelValue(canonical, nextEffort));
                        }}
                        role="option"
                        type="button"
                      >
                        <span className="dwf-model-option-copy">
                          <span className="dwf-model-option-name">{model.name}</span>
                          {model.name !== model.id ? (
                            <span className="dwf-model-option-id dwf-mono">{model.id}</span>
                          ) : null}
                        </span>
                        {active ? <Check aria-hidden="true" className="dwf-model-option-check" size={13} /> : null}
                      </button>
                    );
                  })}
                </div>
              ))}

              {base && !isAuto && !matched && showCustomBase ? (
                <div className="dwf-model-group">
                  <button
                    aria-selected
                    className="dwf-model-option is-active"
                    disabled={disabled}
                    onClick={() => setOpen(false)}
                    role="option"
                    type="button"
                  >
                    <span className="dwf-model-option-copy">
                      <span className="dwf-model-option-name dwf-mono">{base}</span>
                    </span>
                    <Check aria-hidden="true" className="dwf-model-option-check" size={13} />
                  </button>
                </div>
              ) : null}

              {!hasAnyOption ? (
                <div
                  className="dwf-model-empty"
                  data-testid={testId ? `${testId}-search-empty` : 'workflow-model-search-empty'}
                >
                  {searchEmptyLabel}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {matched && efforts.length > 0 ? (
          <select
            aria-label={effortLabel ? `${ariaLabel} · ${effortLabel}` : ariaLabel}
            className="dwf-model-effort"
            disabled={disabled}
            onChange={(event) => onChange(joinModelValue(matched.canonical, event.target.value))}
            value={activeEffort}
          >
            {efforts.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        ) : null}
      </div>
    </div>
  );
}
