import fs from 'node:fs';
import path from 'node:path';

const [archive, expression = '.', destination] = process.argv.slice(2);
if (!archive) throw new Error('Usage: node scripts/inspect-asar.mjs <app.asar> <regex> [destination]');
const match = new RegExp(expression);
const descriptor = fs.openSync(archive, 'r');
try {
  const prefix = Buffer.alloc(16);
  fs.readSync(descriptor, prefix, 0, prefix.length, 0);
  const headerSize = prefix.readUInt32LE(4);
  const headerLength = prefix.readUInt32LE(12);
  if (headerLength > headerSize || headerSize > 64 * 1024 * 1024) throw new Error('Invalid ASAR header');
  const bytes = Buffer.alloc(headerLength);
  fs.readSync(descriptor, bytes, 0, bytes.length, 16);
  const header = JSON.parse(bytes.toString('utf8'));
  const selected = [];
  function walk(directory, parent = '') {
    for (const [name, entry] of Object.entries(directory.files ?? {})) {
      const relative = parent ? `${parent}/${name}` : name;
      if (entry.files) walk(entry, relative);
      else if (match.test(relative) && !entry.link) selected.push({ relative, ...entry });
    }
  }
  walk(header);
  let total = 0;
  for (const entry of selected) {
    total += entry.size;
    if (!destination) {
      console.log(`${entry.relative}\t${entry.size}${entry.unpacked ? '\tunpacked' : ''}`);
      continue;
    }
    const root = path.resolve(destination);
    const target = path.resolve(root, entry.relative);
    if (!target.startsWith(`${root}${path.sep}`)) throw new Error(`Unsafe path: ${entry.relative}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (entry.unpacked) {
      fs.copyFileSync(path.join(`${archive}.unpacked`, entry.relative), target);
    } else {
      const content = Buffer.alloc(entry.size);
      const count = fs.readSync(descriptor, content, 0, content.length, 8 + headerSize + Number(entry.offset));
      if (count !== content.length) throw new Error(`Incomplete read: ${entry.relative}`);
      fs.writeFileSync(target, content);
    }
  }
  console.error(JSON.stringify({ archive, files: selected.length, bytes: total, destination }));
} finally {
  fs.closeSync(descriptor);
}
