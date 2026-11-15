import { Context } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as client from '../src/client/index.js';

const contexts: Context[] = [];

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
  vi.unstubAllGlobals();
});

function fixture(withTabs = true) {
  const ctx = new Context();
  contexts.push(ctx);
  const removeStyle = vi.fn();
  const appendStyle = vi.fn();
  vi.stubGlobal('document', {
    createElement: () => ({ dataset: {}, textContent: '', remove: removeStyle }),
    head: { append: appendStyle },
  });
  const registrations = new Map<string, unknown>();
  const slots = {
    inject: (_name: string, register: () => () => void) => register(),
    register: (definition: { name: string; key?: string; id?: string }) => {
      const key = `${definition.name}:${definition.key ?? definition.id}`;
      registrations.set(key, definition);
      return () => { registrations.delete(key); };
    },
  };
  const unregisterTab = vi.fn();
  const tabs = { register: vi.fn(() => unregisterTab) };
  const unregisterLocale = vi.fn();
  const locale = { bind: () => (key: string) => key, register: vi.fn(() => unregisterLocale) };
  const services = {
    connection: {}, locale, slots,
    sidebarRight: {}, uiWorkspace: {},
    ...(withTabs ? { sidebarRightTabs: tabs } : {}),
  };
  ctx.plugin({ apply(provider) {
    for (const [name, value] of Object.entries(services)) provider.reflect.provide(name, value);
  } });
  const fiber = ctx.plugin(client);
  return { ctx, fiber, tabs, locale, unregisterLocale, unregisterTab, registrations, appendStyle, removeStyle };
}

describe('Harness client activation', () => {
  it('activates under the real Cordis service guard and disposes its UI', async () => {
    const { fiber, tabs, locale, unregisterLocale, unregisterTab, registrations, appendStyle, removeStyle } = fixture();
    await vi.waitFor(() => expect(fiber.state).toBe(2));
    expect(tabs.register).toHaveBeenCalledOnce();
    expect(registrations.size).toBe(5);
    expect(appendStyle).toHaveBeenCalledOnce();
    expect(locale.register).toHaveBeenCalledWith('dsh-workflow', {
      en: expect.objectContaining({ 'view.runs': 'Runs', 'session.select': 'Conversation' }),
      zh: expect.objectContaining({ 'view.runs': '\u8fd0\u884c', 'session.select': '\u4f1a\u8bdd' }),
    });
    await fiber.dispose();
    expect(registrations.size).toBe(0);
    expect(unregisterTab).toHaveBeenCalledOnce();
    expect(removeStyle).toHaveBeenCalledOnce();
    expect(unregisterLocale).toHaveBeenCalledOnce();
  });

  it('waits for the right sidebar provider before activating', async () => {
    const { ctx, fiber, tabs, appendStyle } = fixture(false);
    await fiber.inertia;
    expect(fiber.state).toBe(0);
    expect(appendStyle).not.toHaveBeenCalled();
    ctx.plugin({ apply(provider) { provider.reflect.provide('sidebarRightTabs', tabs); } });
    await vi.waitFor(() => expect(fiber.state).toBe(2));
    expect(tabs.register).toHaveBeenCalledOnce();
  });
});
