/**
 * Socket.IO 事件收发两端的配对检查（重构安全网）。
 *
 * 2026-09-26 共享笔记丢失，就是重构时删掉了前端的 notes:update / notes:sync 接线：
 * 服务端照收照发，界面毫无异常，但写进去的字既不落盘也不同步。这个脚本静态扫出
 * 所有事件名，按方向（前端→服务端 / 服务端→前端）列出「有人发没人收」「有人收没人发」，
 * 并和 scripts/socket-events.baseline.json 比对：任何一个事件从任何一端消失或新增都算失败。
 *
 *   node scripts/check-socket-events.js            比对基准，有变化时 exit 1
 *   node scripts/check-socket-events.js --update   确认变化是有意的之后，重写基准
 *
 * 只认字面量事件名：`.emit('x'` / `socket.on('x'`，外加 lib/combat 的 emitPerRole('x'
 * 和 `emit(cond ? 'a' : 'b'` 两种写法。新写法扫不到时会表现为「有人收没人发」，到时补一条正则。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASELINE = path.join(__dirname, 'socket-events.baseline.json');
/** Socket.IO 自带的事件，不需要对端 */
const BUILTIN = new Set(['connect', 'connection', 'disconnect', 'connect_error']);

const EMIT_RES = [
  /\.emit\(\s*(['"])([^'"]+)\1/g,                      // socket.emit / io.emit / socket.broadcast.emit / io.to(x).emit
  /\bemitPerRole\(\s*(['"])([^'"]+)\1/g,               // lib/combat：按身份逐个 socket 发
  /\.emit\(\s*[^,'"]*\?\s*(['"])([^'"]+)\1\s*:/g,      // emit(cond ? 'a' : 'b') 的 a
  /\.emit\(\s*[^,'"]*\?\s*['"][^'"]+['"]\s*:\s*(['"])([^'"]+)\1/g  // ……的 b
];
// 只认接收者叫 socket 的（含 ctx.socket），排除 Konva 的 node.on('click') 和 ASR 的 ws.on('message')
const ON_RE = /\bsocket\.on\(\s*(['"])([^'"]+)\1/g;

function listFiles(dir, exts) {
  return fs.readdirSync(path.join(ROOT, dir), { recursive: true })
    .filter(f => exts.includes(path.extname(f)))
    .map(f => path.join(dir, f));
}

function scan(files) {
  const emits = new Set();
  const ons = new Set();
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const re of EMIT_RES) for (const m of src.matchAll(re)) emits.add(m[2]);
    for (const m of src.matchAll(ON_RE)) ons.add(m[2]);
  }
  for (const b of BUILTIN) { emits.delete(b); ons.delete(b); }
  return { emits, ons };
}

const server = scan(['server.js', ...listFiles('lib', ['.js'])]);
const client = scan(listFiles('public', ['.js', '.html']));

const sorted = s => [...s].sort();
const minus = (a, b) => sorted([...a].filter(x => !b.has(x)));

const current = {
  clientEmit: sorted(client.emits),
  serverOn: sorted(server.ons),
  serverEmit: sorted(server.emits),
  clientOn: sorted(client.ons)
};

const oneSided = [
  ['前端发了、服务端没人收', minus(client.emits, server.ons)],
  ['服务端在收、前端从没发', minus(server.ons, client.emits)],
  ['服务端发了、前端没人收', minus(server.emits, client.ons)],
  ['前端在收、服务端从没发', minus(client.ons, server.emits)]
];
console.log(`前端→服务端 ${current.clientEmit.length} 个，服务端→前端 ${current.serverEmit.length} 个事件`);
for (const [title, list] of oneSided) {
  if (list.length) console.log(`  ${title}：${list.join('、')}`);
}

if (process.argv.includes('--update')) {
  fs.writeFileSync(BASELINE, JSON.stringify(current, null, 2) + '\n');
  console.log(`已写入基准 ${path.relative(ROOT, BASELINE)}`);
  process.exit(0);
}

if (!fs.existsSync(BASELINE)) {
  console.error('还没有基准，先跑一次 --update');
  process.exit(1);
}
const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
let changed = false;
for (const key of Object.keys(current)) {
  const was = new Set(baseline[key] || []);
  const now = new Set(current[key]);
  const gone = minus(was, now);
  const added = minus(now, was);
  if (gone.length) console.error(`✗ ${key} 少了：${gone.join('、')}`);
  if (added.length) console.error(`✗ ${key} 多了：${added.join('、')}`);
  if (gone.length || added.length) changed = true;
}
if (changed) {
  console.error('事件表和基准不一致。确认是有意的改动后跑 --update 重写基准');
  process.exit(1);
}
console.log('✓ 与基准一致');
