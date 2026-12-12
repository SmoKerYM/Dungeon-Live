/**
 * 冒烟测试（重构安全网之二）：把最容易被重构静默弄坏的几条多人往返各走一遍。
 *
 * 起一个独立的服务端（临时目录里的空数据、端口 3100、清空 AI key），用本机的 Google Chrome
 * 开 DM 和玩家两个页面。不碰 ./data，不调任何 AI 接口，跑完把临时目录删掉。
 *
 *   node scripts/smoke.js
 *
 * 断言尽量走 DOM；画布上的东西（棋子）只能读页面里的全局变量 worldTokensData。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const PORT = 3100;
const BASE = `http://localhost:${PORT}`;
const DM = '冒烟DM';
const PLAYER = '冒烟玩家';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-smoke-'));
const serverLog = [];
let server = null;
let browser = null;

async function startServer() {
  const env = { ...process.env, PORT: String(PORT), DEEPSEEK_API_KEY: '', ASR_API_KEY: '' };
  delete env.NODE_ENV;   // 生产模式会去读写 /data
  // 数据路径是相对 cwd 的 ./data/...，所以 cwd 指向临时目录就和本地数据完全隔离
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: dataDir, env });
  server.stdout.on('data', d => serverLog.push(String(d)));
  server.stderr.on('data', d => serverLog.push(String(d)));
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE)).ok) return; } catch { /* 还没起来 */ }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('服务端 10 秒内没起来');
}

async function openAs(name, role) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  // 跳过登录页：game.html 只认 sessionStorage 里的 userData
  await ctx.addInitScript(([n, r]) => {
    sessionStorage.setItem('userData', JSON.stringify({ name: n, role: r }));
  }, [name, role]);
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);   // 本地往返都是毫秒级，等 5 秒还没到就是坏了
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  await page.goto(`${BASE}/game.html`);
  await page.waitForFunction(() => hasJoined === true);
  return page;
}

const readData = f => {
  try { return fs.readFileSync(path.join(dataDir, 'data', f), 'utf8'); } catch { return ''; }
};

async function waitFor(cond, what, timeout = 5000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`等不到：${what}`);
}

async function sendChat(page, text) {
  const input = page.locator('#chat-panel-input');
  if (!(await input.isVisible())) await page.click('#chat-rail-btn');
  await input.fill(text);
  await input.press('Enter');
}

async function main() {
  await startServer();
  browser = await chromium.launch({ channel: 'chrome' });
  let dm, pl;

  const steps = [
    ['DM 和玩家加入，玩家选色后 DM 的名单里看得到', async () => {
      dm = await openAs(DM, 'DM');
      pl = await openAs(PLAYER, 'Player');
      await pl.click('#color-modal .color-option:has-text("橙")');
      await dm.waitForFunction(n => rosterData.some(p => p.name === n && p.color === 'orange'), PLAYER);
    }],
    ['聊天：DM 发的消息玩家收得到，并落盘', async () => {
      await sendChat(dm, '冒烟测试 hello');
      await pl.waitForFunction(() => document.getElementById('chat-panel-messages').textContent.includes('冒烟测试 hello'));
      await waitFor(() => readData('chat_history.json').includes('冒烟测试 hello'), 'chat_history.json 写入');
    }],
    ['掷骰：玩家 /d20，DM 看到骰子卡片', async () => {
      await sendChat(pl, '/d20');
      await dm.waitForSelector('#chat-panel-messages .dice-card');
    }],
    ['reaction：DM 点 😂，玩家那边出现计数', async () => {
      await dm.hover('#chat-panel-messages .dice-card');
      await dm.click('#chat-panel-messages .dice-react-picker button[data-emoji="😂"]');
      await pl.waitForFunction(() => [...document.querySelectorAll('.dice-reaction')]
        .some(el => el.textContent.includes('😂') && el.textContent.includes('1')));
    }],
    ['共享笔记：玩家写 → DM 收到 → notes.txt 变了 → 玩家刷新后还在', async () => {
      const text = `冒烟笔记 ${Date.now()}`;
      await pl.click('[data-panel="panel-notes"]');
      await pl.fill('#notes-textarea', text);
      await dm.waitForFunction(t => document.getElementById('notes-textarea').value === t, text);
      await waitFor(() => readData('notes.txt') === text, 'notes.txt 写入');
      await pl.reload();
      await pl.waitForFunction(() => hasJoined === true);
      await pl.waitForFunction(t => document.getElementById('notes-textarea').value === t, text);
    }],
    ['棋子：玩家放下自己的棋子，DM 画布上有，并落盘', async () => {
      await pl.click('[data-panel="panel-players"]');
      await pl.click('#panel-players button[data-color="orange"]');
      await dm.waitForFunction(() => worldTokensData.some(t => t.color === 'orange'));
      await waitFor(() => readData('world.json').includes('"orange"'), 'world.json 写入');
    }],
    ['战斗轮：DM 点「战斗」，玩家聊天窗进入战斗；再点结束', async () => {
      await dm.click('#combat-rail-btn');
      await pl.waitForFunction(() => document.getElementById('panel-chat').classList.contains('in-combat') &&
        document.getElementById('combat-banner').textContent.includes('战斗中'));
      await dm.click('#combat-rail-btn');
      await pl.waitForFunction(() => !document.getElementById('panel-chat').classList.contains('in-combat'));
    }],
    ['两个页面都没有未捕获的 JS 异常', async () => {
      const errs = [...dm.errors.map(e => `DM: ${e}`), ...pl.errors.map(e => `玩家: ${e}`)];
      if (errs.length) throw new Error(errs.join('\n'));
    }]
  ];

  for (const [name, fn] of steps) {
    try {
      await fn();
      console.log(`✓ ${name}`);
    } catch (err) {
      console.error(`✗ ${name}\n  ${err.message.split('\n').join('\n  ')}`);
      console.error('--- 服务端输出（最后 20 行）---\n' + serverLog.join('').split('\n').slice(-20).join('\n'));
      process.exitCode = 1;
      return;
    }
  }
  console.log('冒烟测试全部通过');
}

main()
  .catch(err => { console.error(err); process.exitCode = 1; })
  .finally(async () => {
    if (browser) await browser.close();
    if (server) server.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
