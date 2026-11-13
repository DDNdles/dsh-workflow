import fs from 'node:fs/promises';

const target = (await (await fetch('http://127.0.0.1:9230/json/list')).json())[0];
if (!target) throw new Error('No DSH inspector target');
const socket = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map();
let next = 0;
socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(String(data));
  const request = pending.get(message.id);
  if (!request) return;
  pending.delete(message.id);
  message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result);
});
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
try {
  await call('Runtime.enable');
  const { root } = await call('DOM.getDocument', { depth: 4 });
  if (process.argv.includes('--tree')) {
    console.log(JSON.stringify(root, null, 2));
  } else {
    const host = root.children?.find((node) => node.nodeName.toLowerCase() === 'host');
    const context = host?.children?.[0];
    if (!context) throw new Error('Host root Context is unavailable');
    const { object } = await call('DOM.resolveNode', { nodeId: context.nodeId });
    const expression = await fs.readFile(process.argv[2], 'utf8');
    const result = await call('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: `async function () { const ctx = this; ${expression} }`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    const text = JSON.stringify(result.result.value, null, 2);
    if (process.argv[3]) {
      await fs.writeFile(process.argv[3], `${text}\n`);
      console.log(`Inspection saved to ${process.argv[3]} (${text.length} characters)`);
    } else console.log(text);
  }
} finally {
  socket.close();
}
