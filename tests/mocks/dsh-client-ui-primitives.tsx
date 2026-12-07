import React, { forwardRef, type ButtonHTMLAttributes, type ComponentPropsWithoutRef, type InputHTMLAttributes, type ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'ghost' | 'outline' | 'toolbar';

export const Button = forwardRef<HTMLButtonElement, {
  variant?: ButtonVariant;
  size?: 'md' | 'sm';
  icon?: ReactNode;
  className?: string;
  children?: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>>(function Button(
  { variant = 'ghost', size = 'md', icon, className = '', children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      data-primitive="Button"
      data-variant={variant}
      data-size={size}
      className={className}
      {...rest}
    >
      {icon != null ? <span>{icon}</span> : null}
      {children}
    </button>
  );
});

export const Input = forwardRef<HTMLInputElement, {
  icon?: ReactNode;
  className?: string;
} & InputHTMLAttributes<HTMLInputElement>>(function Input({ icon, className = '', ...rest }, ref) {
  return (
    <span className={className} data-primitive="Input">
      {icon != null ? <span>{icon}</span> : null}
      <input ref={ref} {...rest} />
    </span>
  );
});

export type TagTone = 'outline' | 'solid' | 'neutral' | 'quiet' | 'success' | 'info' | 'warning' | 'danger';

export function Tag({ tone = 'outline', className = '', children }: {
  tone?: TagTone;
  className?: string;
  children?: ReactNode;
}) {
  return <span className={className} data-primitive="Tag" data-tone={tone}>{children}</span>;
}

export function Toast({ text, tone }: {
  text: string;
  icon?: ReactNode;
  tone?: 'success';
  anchor?: HTMLElement | null;
  holdMs?: number;
  onDone: () => void;
}) {
  return <div role="alert" data-primitive="Toast" data-tone={tone}>{text}</div>;
}

export const MenuSurface = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<'div'> & {
  compact?: boolean;
  phase?: 'enter' | 'dismiss' | 'replace';
}>(function MenuSurface({ compact: _compact, phase, children, ...props }, ref) {
  return <div {...props} ref={ref} data-primitive="MenuSurface" data-menu-phase={phase}>{children}</div>;
});

export function MenuGroup({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <section role="group" data-primitive="MenuGroup" data-menu-group="">
      <div data-menu-group-heading="">{label}</div>
      {children}
    </section>
  );
}

export function observeStickyMenuGroups(_viewport: HTMLElement): () => void {
  return () => {};
}

export interface MenuItem {
  id: string;
  label: ReactNode;
  disabled?: boolean;
  icon?: ReactNode;
  danger?: boolean;
}

export type MenuEntry = MenuItem | { type: 'separator'; id: string } | { type: 'label'; id: string; text: string };

export function Menu({ open, anchor, items = [], selectedId, onSelect, className = '', listClassName = '' }: {
  open: boolean;
  anchor: ReactNode;
  items?: readonly MenuEntry[];
  selectedId?: string;
  onSelect?: (id: string) => void;
  onClose: () => void;
  align?: 'start' | 'end';
  side?: 'bottom' | 'top' | 'right';
  portal?: boolean;
  minWidthFromAnchor?: boolean;
  className?: string;
  listClassName?: string;
}) {
  return (
    <span className={className} data-primitive="Menu">
      {anchor}
      {open ? (
        <div role="menu" className={listClassName}>
          {items.map((entry) => {
            if ('type' in entry) return null;
            const selected = entry.id === selectedId;
            return (
              <button
                key={entry.id}
                type="button"
                role="menuitem"
                disabled={entry.disabled}
                data-selected={selected ? 'true' : undefined}
                onClick={() => onSelect?.(entry.id)}
              >
                {entry.icon}
                <span>{entry.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </span>
  );
}

function makeIcon(id: string) {
  return function MockIcon({ size = 16, className }: { size?: number; className?: string }) {
    return <svg width={size} height={size} className={className} data-icon={id} aria-hidden="true" />;
  };
}

export const IconCheckOutlineRegular = makeIcon('dsw-icon-check-outline-regular');
export const IconChevronDownOutlineRegular = makeIcon('dsw-icon-chevron-down-outline-regular');
export const IconCloseFillRegular = makeIcon('dsw-icon-close-fill-regular');
export const IconCloseOutlineRegular = makeIcon('dsw-icon-close-outline-regular');
export const IconCodeOutlineRegular = makeIcon('dsw-icon-code-outline-regular');
export const IconDataOutlineRegular = makeIcon('dsw-icon-data-outline-regular');
export const IconPlayOutlineRegular = makeIcon('dsw-icon-play-outline-regular');
export const IconSearchOutlineRegular = makeIcon('dsw-icon-search-outline-regular');
export const IconShieldOutlineRegular = makeIcon('dsw-icon-shield-outline-regular');
export const IconSparkleRegular = makeIcon('dsw-icon-sparkle-regular');
export const IconStopFillRegular = makeIcon('dsw-icon-stop-fill-regular');
export const IconWarningOutlineRegular = makeIcon('dsw-icon-warning-outline-regular');
export const PermissionIconReadOnlyRegular = makeIcon('dsw-permission-read-only-regular');
export const PermissionIconWorkspaceWriteRegular = makeIcon('dsw-permission-workspace-write-regular');
export const PermissionIconFullAccessRegular = makeIcon('dsw-permission-full-access-regular');
