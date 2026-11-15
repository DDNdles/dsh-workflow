import { Context } from '@deepseek-ai/cordis';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@deepseek-ai/dsh-llm', () => ({ createUserMessage: vi.fn() }));
vi.mock('@deepseek-ai/dsh-home-paths', () => ({ resolveDshHome: () => '.' }));
vi.mock('../src/host/service.js', () => ({ WorkflowService: class {
  backend = {};
  close = vi.fn();
} }));

import * as host from '../src/host/index.js';

let root: Context | undefined;
afterEach(async () => { await root?.fiber.dispose(); });

it('activates the complete Host entry with its packaged skill and Remote service', async () => {
  const ctx = root = new Context();
  const unregister = vi.fn();
  const registerSkill = vi.fn(() => unregister);
  const registerTool = vi.fn(() => () => {});
  ctx.plugin({ apply(provider) {
    for (const name of host.inject) provider.reflect.provide(name, {
      registerProvider: () => () => {},
      register: name === 'skills' ? registerSkill : name === 'tools' ? registerTool : () => () => {},
    });
  } });
  const fiber = ctx.plugin(host);
  await vi.waitFor(async () => {
    if (fiber.state === 3) await fiber.await();
    expect(fiber.state).toBe(2);
  });
  expect(ctx.get('dshWorkflow')).toBeDefined();
  expect(registerSkill).toHaveBeenCalledWith(expect.objectContaining({ name: 'dynamic-workflows', description: expect.stringContaining('CreateWorkflow') }));
  expect(registerTool).toHaveBeenCalled();
  await fiber.dispose();
  expect(ctx.get('dshWorkflow')).toBeUndefined();
  expect(unregister).toHaveBeenCalledOnce();
});
