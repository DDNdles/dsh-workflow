import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  ChartLine,
  ChevronRight,
  FileText,
  Gauge,
  SquareKanban,
  Table2,
} from 'lucide-react';
import {
  applyArtifactItems,
  artifactTextContent,
  collectReportItems,
  parseArtifactSpec,
  type ArtifactPresetKind,
} from './artifacts.js';

type Translator = (key: string, params?: Record<string, unknown>) => string;
type Rpc = (endpoint: string, payload?: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;

export interface ArtifactSummaryItem {
  id: string;
  kind: string;
  title?: string;
  description?: string;
  version?: number;
  contentType?: string;
  bytes?: number;
  sourcePath?: string;
  itemCount?: number;
  primary?: boolean;
  spec?: unknown;
}

const PRESET_KINDS = new Set(['chart', 'table', 'metrics', 'board']);
const TEXT_PREVIEW_MAX_BYTES = 256 * 1024;
const IMAGE_PREVIEW_MAX_BYTES = 4 * 1024 * 1024;

interface CachedArtifactPreview {
  text?: string;
  objectUrl?: string;
  error?: boolean;
}

const previewCache = new Map<string, CachedArtifactPreview>();

export function isArtifactPresetKind(kind: string): kind is ArtifactPresetKind {
  return PRESET_KINDS.has(kind);
}

export function artifactDisplayTitle(artifact: Pick<ArtifactSummaryItem, 'id' | 'title'>): string {
  const title = artifact.title?.trim();
  return title && title.length > 0 ? title : artifact.id;
}

export function resolvePrimaryArtifact<T extends ArtifactSummaryItem>(
  artifacts: readonly T[],
): T | undefined {
  if (artifacts.length === 0) return undefined;
  const flagged = artifacts.find((a) => a.primary === true);
  if (flagged) return flagged;
  return artifacts.length === 1 ? artifacts[0] : undefined;
}

export function formatArtifactBytes(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function artifactDetailText(artifact: ArtifactSummaryItem, t: Translator): string | undefined {
  if (isArtifactPresetKind(artifact.kind)) {
    const count = Number(artifact.itemCount ?? 0);
    return Number.isFinite(count) ? t('artifacts.items', { count }) : undefined;
  }
  const size = formatArtifactBytes(artifact.bytes);
  return size.length > 0 ? size : undefined;
}

export function artifactKindLabel(kind: string, t: Translator): string {
  const key = `artifacts.kind.${kind}`;
  const translated = t(key);
  return translated === key ? kind : translated;
}

export function artifactFileBadge(artifact: Pick<ArtifactSummaryItem, 'sourcePath' | 'contentType'>): string | undefined {
  const ext = artifact.sourcePath?.match(/\.([a-z0-9]{1,5})$/iu)?.[1];
  if (ext) return ext.toUpperCase();
  const subtype = artifact.contentType?.split('/')[1]?.split(';')[0]?.trim().toLowerCase();
  if (!subtype) return undefined;
  const map: Record<string, string> = {
    'x-markdown': 'MD',
    markdown: 'MD',
    plain: 'TXT',
    json: 'JSON',
    csv: 'CSV',
    pdf: 'PDF',
    png: 'PNG',
    jpeg: 'JPG',
    svg: 'SVG',
  };
  return map[subtype] ?? subtype.slice(0, 5).toUpperCase();
}

function MarkdownKindGlyph({ size = 15 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className="dwf-kind-md-svg"
      height={size}
      viewBox="0 0 18 14"
      width={Math.round(size * 1.28)}
    >
      <path
        d="M2 11.5V2.5h2.1l2.4 3.4 2.4-3.4H11v9H9V5.8L6.5 9.2 4 5.8v5.7H2zm12.2 0l-2.5-3.2h1.6V2.5h1.8v5.8h1.6l-2.5 3.2z"
        fill="#38BDF8"
      />
    </svg>
  );
}

export function ArtifactKindGlyph({ kind, size = 15 }: { kind: string; size?: number }) {
  if (kind === 'markdown') return <MarkdownKindGlyph size={size} />;
  if (kind === 'chart') return <ChartLine aria-hidden="true" className="dwf-kind-icon" size={size} />;
  if (kind === 'table') return <Table2 aria-hidden="true" className="dwf-kind-icon" size={size} />;
  if (kind === 'metrics') return <Gauge aria-hidden="true" className="dwf-kind-icon" size={size} />;
  if (kind === 'board') return <SquareKanban aria-hidden="true" className="dwf-kind-icon" size={size} />;
  return <FileText aria-hidden="true" className="dwf-kind-icon" size={size} />;
}

export function ArtifactSheetGlyph({ badge }: { badge?: string }) {
  return (
    <div aria-hidden="true" className="dwf-sheet-glyph">
      <div className="dwf-sheet-page">
        <span className="dwf-sheet-line is-long" />
        <span className="dwf-sheet-line" />
        <span className="dwf-sheet-line is-short" />
        {badge ? <span className="dwf-sheet-badge">{badge}</span> : null}
      </div>
    </div>
  );
}

function decodeBase64Bytes(base64: string): Uint8Array {
  if (!base64) return new Uint8Array(0);
  if (typeof atob === 'function') {
    const raw = atob(base64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  }
  return Uint8Array.from(Buffer.from(base64, 'base64'));
}

function deriveSnippetFromText(text: string): string | undefined {
  const lines = text.split(/\r?\n/u);
  const prose: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('```') || line.startsWith('|') || line === '---') continue;
    if (prose.length === 0 && (/^(报告日期|运行标识|date:|run:)/iu.test(line) || line.startsWith('- '))) continue;
    prose.push(line.replace(/^[-*]\s+/, '').replace(/`([^`]+)`/g, '$1'));
    if (prose.join(' ').length >= 110) break;
  }
  if (prose.length === 0) return undefined;
  return prose.join(' ').slice(0, 140);
}

export function extractArtifactMetaFromSnapshot(snapshot: any): Map<string, { description?: string; spec?: unknown }> {
  const map = new Map<string, { description?: string; spec?: unknown }>();
  for (const stored of snapshot?.events ?? []) {
    const event = stored?.event;
    if (event?.type === 'artifact-published' && event.artifact?.id) {
      const desc = typeof event.artifact.description === 'string' ? event.artifact.description.trim() : undefined;
      map.set(event.artifact.id, {
        ...(desc ? { description: desc } : {}),
        ...(event.artifact.spec === undefined ? {} : { spec: event.artifact.spec }),
      });
    }
  }
  for (const node of snapshot?.nodes ?? []) {
    const res = node?.result;
    if (res && typeof res.id === 'string') {
      const prev = map.get(res.id) ?? {};
      const desc = typeof res.description === 'string' ? res.description.trim() : prev.description;
      map.set(res.id, {
        ...(desc ? { description: desc } : {}),
        ...(res.spec !== undefined ? { spec: res.spec } : prev.spec !== undefined ? { spec: prev.spec } : {}),
      });
    }
  }
  return map;
}

function previewModeFor(artifact: ArtifactSummaryItem): 'markdown' | 'csv' | 'text' | 'image' | undefined {
  const ct = artifact.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  const bytes = artifact.bytes;
  if (artifact.kind === 'markdown' || ct === 'text/markdown') {
    return bytes !== undefined && bytes > TEXT_PREVIEW_MAX_BYTES ? undefined : 'markdown';
  }
  if (ct.startsWith('image/')) {
    return bytes !== undefined && bytes > IMAGE_PREVIEW_MAX_BYTES ? undefined : 'image';
  }
  if (bytes !== undefined && bytes > TEXT_PREVIEW_MAX_BYTES) return undefined;
  if (ct === 'text/csv') return 'csv';
  if (ct === 'text/plain' || ct === 'application/json') return 'text';
  return undefined;
}

function renderMiniLines(text: string) {
  const lines = text.split(/\r?\n/u).slice(0, 9);
  return (
    <div className="dwf-preview-doc">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div className="dwf-preview-spacer" key={i} />;
        if (trimmed.startsWith('#')) {
          return (
            <div className="dwf-preview-heading" key={i}>
              {trimmed.replace(/^#+\s*/, '')}
            </div>
          );
        }
        return (
          <div className="dwf-preview-line" key={i}>
            {trimmed.replace(/`([^`]+)`/g, '$1')}
          </div>
        );
      })}
    </div>
  );
}

export function WorkflowArtifactTilePreview({
  artifact,
  runId,
  snapshot,
  rpc,
  onSnippet,
}: {
  artifact: ArtifactSummaryItem;
  runId: string;
  snapshot?: any;
  rpc?: Rpc;
  onSnippet?: (id: string, snippet: string) => void;
}) {
  const version = Number(artifact.version ?? 1);
  const cacheKey = `${runId}:${artifact.id}:${version}`;
  const mode = isArtifactPresetKind(artifact.kind) ? undefined : previewModeFor(artifact);
  const [cached, setCached] = useState<CachedArtifactPreview | undefined>(() => previewCache.get(cacheKey));

  useEffect(() => {
    if (!rpc || !mode || typeof window === 'undefined') return;
    if (previewCache.has(cacheKey)) {
      const hit = previewCache.get(cacheKey);
      setCached(hit);
      if (hit?.text && onSnippet) {
        const snip = deriveSnippetFromText(hit.text);
        if (snip) onSnippet(artifact.id, snip);
      }
      return;
    }
    const controller = new AbortController();
    void rpc('artifact', { runId, id: artifact.id, version }, controller.signal)
      .then((record: any) => {
        if (controller.signal.aborted) return;
        const bytes = decodeBase64Bytes(record?.base64 ?? '');
        if (mode === 'image' && typeof URL?.createObjectURL === 'function') {
          const url = URL.createObjectURL(
            new Blob([bytes.buffer as ArrayBuffer], { type: record?.contentType ?? 'image/png' }),
          );
          const next: CachedArtifactPreview = { objectUrl: url };
          previewCache.set(cacheKey, next);
          setCached(next);
          return;
        }
        if (artifactTextContent(artifact.kind, record?.contentType ?? artifact.contentType)) {
          const text = new TextDecoder().decode(bytes.subarray(0, 8192)).slice(0, 1200);
          const next: CachedArtifactPreview = { text };
          previewCache.set(cacheKey, next);
          setCached(next);
          if (onSnippet) {
            const snip = deriveSnippetFromText(text);
            if (snip) onSnippet(artifact.id, snip);
          }
          return;
        }
        previewCache.set(cacheKey, { error: true });
        setCached({ error: true });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          previewCache.set(cacheKey, { error: true });
          setCached({ error: true });
        }
      });
    return () => controller.abort();
  }, [rpc, runId, artifact.id, artifact.kind, artifact.contentType, version, mode, cacheKey]);

  const badge = artifact.kind === 'file' ? artifactFileBadge(artifact) : undefined;
  const presetSpec = useMemo(() => {
    if (!isArtifactPresetKind(artifact.kind) || !artifact.spec) return undefined;
    let raw = artifact.spec;
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch {
        return undefined;
      }
    }
    return parseArtifactSpec(artifact.kind, raw);
  }, [artifact.kind, artifact.spec]);

  if (presetSpec) {
    const items = collectReportItems(snapshot, artifact.id);
    const applied = applyArtifactItems(artifact.kind as ArtifactPresetKind, presetSpec, items);
    if (applied.kind === 'metrics') {
      return (
        <div className="dwf-preview-preset" data-preview-mode="preset">
          {applied.tiles.slice(0, 4).map((tile) => (
            <div className="dwf-preview-metric" key={tile.field}>
              <span className="dwf-preview-metric-val dwf-num">{tile.value ?? '—'}</span>
              <span className="dwf-preview-metric-lbl">{tile.label}</span>
            </div>
          ))}
        </div>
      );
    }
    if (applied.kind === 'table') {
      return (
        <div className="dwf-preview-preset is-table" data-preview-mode="preset">
          {applied.rows.slice(0, 4).map((row) => (
            <div className="dwf-preview-table-row" key={row.id}>
              {row.cells.slice(0, 3).map((cell, idx) => (
                <span className="dwf-preview-table-cell" key={idx}>{cell}</span>
              ))}
            </div>
          ))}
        </div>
      );
    }
    if (applied.kind === 'board') {
      return (
        <div className="dwf-preview-preset is-board" data-preview-mode="preset">
          {applied.columns.slice(0, 4).map((col) => (
            <div className="dwf-preview-board-col" key={col.id}>
              <span className="dwf-preview-board-cnt dwf-num">{col.cards.length}</span>
              <span className="dwf-preview-board-name">{col.id}</span>
            </div>
          ))}
        </div>
      );
    }
    return <ArtifactSheetGlyph badge={artifact.kind.toUpperCase()} />;
  }

  if (mode === 'image' && cached?.objectUrl) {
    return <img alt="" className="dwf-preview-img" src={cached.objectUrl} />;
  }

  if (cached?.text && !cached.error) {
    return (
      <>
        {renderMiniLines(cached.text)}
        <span aria-hidden="true" className="dwf-preview-fade" />
      </>
    );
  }

  return <ArtifactSheetGlyph {...(badge ? { badge } : {})} />;
}

export function WorkflowArtifactRow({
  artifact,
  description,
  preview,
  onOpen,
  t,
}: {
  artifact: ArtifactSummaryItem;
  description?: string;
  preview: React.ReactNode;
  onOpen?: (artifactId: string, version: number) => void;
  t: Translator;
}) {
  const title = artifactDisplayTitle(artifact);
  const kindLabel = artifactKindLabel(artifact.kind, t);
  const detail = artifactDetailText(artifact, t);
  const version = Number(artifact.version ?? 1);
  const desc = (description ?? artifact.description)?.trim();
  const tooltip = [
    `${kindLabel} · ${title}`,
    artifact.sourcePath,
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <div className="dwf-artifact-row" data-testid="workflow-artifact-row" data-variant="row">
      <div aria-hidden="true" className="dwf-artifact-row-frame" data-testid="workflow-artifact-row-frame">
        {preview}
      </div>
      <button
        className={`dwf-artifact-row-hit ${onOpen ? 'is-openable' : ''}`.trim()}
        data-artifact-id={artifact.id}
        disabled={!onOpen}
        onClick={onOpen ? () => onOpen(artifact.id, version) : undefined}
        title={tooltip}
        type="button"
      >
        <span className="dwf-artifact-row-head">
          <ArtifactKindGlyph kind={artifact.kind} size={15} />
          <span className="dwf-artifact-row-title" data-testid="workflow-artifact-row-title">
            {title}
          </span>
          {version >= 2 ? <span className="dwf-artifact-ver dwf-num">v{version}</span> : null}
          {onOpen ? <ArrowUpRight aria-hidden="true" className="dwf-artifact-open-ic" size={13} /> : null}
        </span>
        {desc ? (
          <span className="dwf-artifact-row-desc" data-testid="workflow-artifact-row-description">
            {desc}
          </span>
        ) : null}
        <span className="dwf-artifact-row-meta dwf-num" data-testid="workflow-artifact-row-detail">
          <span>{kindLabel}</span>
          {detail ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{detail}</span>
            </>
          ) : null}
        </span>
      </button>
    </div>
  );
}

export function WorkflowArtifactIndex({
  artifacts,
  onOpen,
  rule = true,
  t,
}: {
  artifacts: readonly ArtifactSummaryItem[];
  onOpen?: (artifactId: string, version: number) => void;
  rule?: boolean;
  t: Translator;
}) {
  if (artifacts.length === 0) return null;
  return (
    <div
      className={`dwf-artifact-index ${rule ? 'has-rule' : ''}`.trim()}
      data-testid="workflow-run-artifact-index"
    >
      {artifacts.map((artifact) => {
        const title = artifactDisplayTitle(artifact);
        const detail = artifactDetailText(artifact, t);
        const version = Number(artifact.version ?? 1);
        const kindLabel = artifactKindLabel(artifact.kind, t);
        const tooltip = [`${kindLabel} · ${title}`, artifact.sourcePath].filter(Boolean).join('\n');
        return (
          <button
            className="dwf-artifact-index-item"
            data-artifact-id={artifact.id}
            data-variant="line"
            disabled={!onOpen}
            key={artifact.id}
            onClick={onOpen ? () => onOpen(artifact.id, version) : undefined}
            title={tooltip}
            type="button"
          >
            <ArtifactKindGlyph kind={artifact.kind} size={14} />
            <span className="dwf-artifact-index-title">{title}</span>
            {detail ? <span className="dwf-artifact-index-detail dwf-num">{detail}</span> : null}
            <ChevronRight aria-hidden="true" className="dwf-artifact-index-chev" size={13} />
          </button>
        );
      })}
    </div>
  );
}

export function WorkflowArtifactTile({
  artifact,
  preview,
  onOpen,
  t,
}: {
  artifact: ArtifactSummaryItem;
  preview: React.ReactNode;
  onOpen?: (artifactId: string, version: number) => void;
  t: Translator;
}) {
  const title = artifactDisplayTitle(artifact);
  const detail = artifactDetailText(artifact, t) ?? artifactKindLabel(artifact.kind, t);
  const version = Number(artifact.version ?? 1);
  return (
    <button
      className="dwf-artifact-tile"
      data-artifact-id={artifact.id}
      disabled={!onOpen}
      onClick={onOpen ? () => onOpen(artifact.id, version) : undefined}
      title={`${artifactKindLabel(artifact.kind, t)} · ${title}`}
      type="button"
    >
      <div className="dwf-artifact-tile-frame">{preview}</div>
      <div className="dwf-artifact-tile-foot">
        <span className="dwf-artifact-tile-title-row">
          <ArtifactKindGlyph kind={artifact.kind} size={13} />
          <span className="dwf-artifact-tile-title">{title}</span>
        </span>
        <span className="dwf-artifact-tile-meta dwf-num">
          {detail}
          {version >= 2 ? ` · v${version}` : ''}
        </span>
      </div>
    </button>
  );
}

export function WorkflowArtifactStrip({
  artifacts,
  onOpen,
  maxVisible = 3,
  t,
}: {
  artifacts: readonly ArtifactSummaryItem[];
  onOpen?: (artifactId: string, version: number) => void;
  maxVisible?: number;
  t: Translator;
}) {
  if (!artifacts || artifacts.length === 0) return null;
  const visible = artifacts.slice(0, maxVisible);
  const overflow = artifacts.length - visible.length;

  return (
    <div className="dwf-artifact-strip" data-testid="workflow-artifact-strip">
      {visible.map((artifact) => {
        const title = artifactDisplayTitle(artifact);
        const version = Number(artifact.version ?? 1);
        const detail = artifactDetailText(artifact, t);
        return (
          <button
            className="dwf-artifact-strip-pill"
            data-artifact-id={artifact.id}
            key={artifact.id}
            onClick={onOpen ? () => onOpen(artifact.id, version) : undefined}
            title={[title, detail, artifact.sourcePath].filter(Boolean).join(' · ')}
            type="button"
          >
            <ArtifactKindGlyph kind={artifact.kind} size={13} />
            <span className="dwf-artifact-strip-name">{title}</span>
          </button>
        );
      })}
      {overflow > 0 ? (
        <button
          className="dwf-artifact-strip-pill is-overflow"
          onClick={onOpen ? () => onOpen(artifacts[0]!.id, Number(artifacts[0]!.version ?? 1)) : undefined}
          type="button"
        >
          +{overflow}
        </button>
      ) : null}
    </div>
  );
}
