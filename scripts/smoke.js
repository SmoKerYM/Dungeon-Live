/**
 * 冒烟测试（重构安全网之二）：把最容易被重构静默弄坏的几条多人往返各走一遍。
 *
 * 起一个独立的服务端（临时目录里的空数据、端口 3100、清空 AI key），用本机的 Google Chrome
 * 开 DM 和玩家两个页面（私聊那步再开一个玩家乙，测完让他退出）。不碰 ./data，不调任何 AI 接口，跑完把临时目录删掉。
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
const PLAYER2 = '冒烟玩家乙';   // 第三个人：测私聊对旁人不可见、测退出

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coc-smoke-'));
const serverLog = [];
let server = null;
let browser = null;
let dm = null;   // DM 的页面
let pl = null;   // 玩家的页面
let p2 = null;   // 玩家乙的页面（私聊那一步才开）

async function startServer() {
  const env = { ...process.env, PORT: String(PORT), DEEPSEEK_API_KEY: '', ASR_API_KEY: '' };
  delete env.NODE_ENV;   // 生产模式会去读写 /data
  // 预置玩家的角色卡：@ai 命中投要读它（敏捷 +3、熟练 +2）
  fs.mkdirSync(path.join(dataDir, 'data'));
  fs.writeFileSync(path.join(dataDir, 'data', 'characters.json'), JSON.stringify({
    [PLAYER]: {
      name: PLAYER, hp: { cur: 10, max: 10 }, ac: 12, proficiencyBonus: 2,
      attributes: { strength: 1, dexterity: 3, constitution: 0, intelligence: 0, wisdom: 0, charisma: 0 },
      savingThrows: [], skills: [], feats: []
    }
  }));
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

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;

async function box(page, sel) {
  const b = await page.locator(sel).boundingBox();
  assert(b, `${sel} 不可见`);
  return b;
}

/** 收起所有浮动窗口（点 ✕），免得挡住画布。用 dispatchEvent：窗口之间互相压着时真点会点到上面那个 */
async function closeAllPanels(page) {
  const first = page.locator('.float-panel.show .close-btn').first();
  for (let i = 0; i < 20 && await first.count(); i++) await first.dispatchEvent('click');
  await page.waitForFunction(() => !document.querySelector('.float-panel.show'));
}

/** 把鼠标移到一块空白画布上（不在任何窗口、按钮上），用来测「移开后自动收起」 */
async function moveAway(page) {
  const p = await page.evaluate(() => {
    const vw = innerWidth, vh = innerHeight;
    const cands = [[vw / 2, 120], [vw - 260, vh / 2], [vw / 2, vh - 180], [vw / 2, vh / 2], [260, 120]];
    const ok = ([x, y]) => document.elementFromPoint(x, y)?.closest('.konvajs-content');
    const hit = cands.find(ok);
    return hit && { x: hit[0], y: hit[1] };
  });
  assert(p, '找不到一块没被窗口挡住的空白画布');
  await page.mouse.move(p.x, p.y, { steps: 3 });
}

/** 真实鼠标拖拽：按下 → 分几步挪过去 → 松开 */
async function mouseDrag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

/** 世界像素坐标 → 页面坐标（跟着当前的平移 / 缩放走） */
function toScreen(page, wx, wy) {
  return page.evaluate(([x, y]) => {
    const r = konvaStage.container().getBoundingClientRect();
    const s = konvaStage.scaleX();
    return { x: r.left + konvaStage.x() + x * s, y: r.top + konvaStage.y() + y * s };
  }, [wx, wy]);
}

/** 在画布上拖：先确认起点真的落在画布上，没被浮动窗口或工具条挡住 */
async function dragOnCanvas(page, from, to) {
  const onCanvas = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.konvajs-content'), from);
  assert(onCanvas, `画布上的点 (${Math.round(from.x)}, ${Math.round(from.y)}) 被别的元素挡住了`);
  await mouseDrag(page, from, to);
}

/** 唯一那张放置地图上某个比例位置的页面坐标（fx/fy 是 0~1） */
async function mapPoint(page, fx, fy) {
  const b = await page.evaluate(() => {
    const n = [...placedMapNodes.values()][0];
    return { x: n.x(), y: n.y(), w: n.width(), h: n.height() };
  });
  return toScreen(page, b.x + b.w * fx, b.y + b.h * fy);
}

/** 让鼠标「进入」地图，触发四角控件显示（Konva 要先有一次移出再移入才发 mouseenter） */
async function hoverMap(page) {
  await page.mouse.move(5, 450);
  const p = await mapPoint(page, 0.15, 0.8);
  await page.mouse.move(p.x, p.y, { steps: 3 });
}

const playerMap = () => pl.evaluate(() => placedMapsData[0] && { ...placedMapsData[0] });
const playerToken = () => pl.evaluate(() => ({ ...worldTokensData.find(t => t.color === 'orange') }));
const playerRect = () => pl.evaluate(() => worldRectsData[0] && { ...worldRectsData[0] });
const readUiPrefs = () => JSON.parse(readData('ui_prefs.json') || '{}');
const readCards = () => JSON.parse(readData('characters.json') || '{}');
const readWorld = () => JSON.parse(readData('world.json') || '{}');
const chatText = page => page.evaluate(() => document.getElementById('chat-panel-messages').textContent);

/** 页面坐标这一点上，Konva 最上层的图形是不是 expr（页面里求值的表达式）那个节点或它的子图形 */
function konvaTopIs(page, pt, expr) {
  return page.evaluate(([{ x, y }, expr]) => {
    const r = konvaStage.container().getBoundingClientRect();
    const hit = konvaStage.getIntersection({ x: x - r.left, y: y - r.top });
    const want = (0, eval)(expr);   // 间接 eval：在全局作用域求值，拿得到页面脚本的顶层 const
    return !!hit && !!want && (hit === want || hit.getParent() === want);
  }, [pt, expr]);
}

async function main() {
  await startServer();
  browser = await chromium.launch({ channel: 'chrome' });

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
    ['@ai 命中投：玩家打字掷骰，DM 看到带逐项明细和伤害行的卡片', async () => {
      await pl.waitForFunction(() => VoiceRoll.canRollFromText());   // 角色卡拉下来之后才能用
      await sendChat(pl, '@ai 用匕首命中投');
      // 规则判得出来、置信度高：预览卡片 1.5 秒后自动掷
      const card = dm.locator('#chat-panel-messages .dice-card:has(.dice-card-label:has-text("命中投"))');
      await card.waitFor();
      const expr = await card.locator('.dice-card-expr').innerText();
      assert(/\+ 3 敏捷（.+）\+ 2 熟练（.+）= \d+/.test(expr), `明细行不对：${expr}`);
      // 掷出 1 是大失败：按规则不投伤害，伤害行只写原因（1/20 的概率，别当成失败）
      if (await card.evaluate(el => el.classList.contains('fumble'))) {
        const skipped = await card.locator('.dice-damage-skipped').innerText();
        assert(skipped.includes('大失败'), `大失败时伤害行不对：${skipped}`);
      } else {
        const dmg = await card.locator('.dice-damage-expr').innerText();
        assert(/\+ 3 敏捷（.+）= \d+$/.test(dmg), `伤害明细不对：${dmg}`);
      }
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
    // ---------- 浮动窗口（都在 DM 页面上测） ----------
    ['浮动窗口：悬浮 350ms 才展开（不固定），移开后自动收起', async () => {
      await closeAllPanels(dm);
      await dm.hover('[data-panel="panel-notes"]');
      await dm.waitForTimeout(150);
      assert(!(await dm.evaluate(() => panelEl('panel-notes').classList.contains('show'))), '悬浮不到 350ms 就弹出来了');
      await dm.waitForSelector('#panel-notes.show');
      assert(!(await dm.evaluate(() => isPinned('panel-notes'))), '悬浮展开的窗口不该被固定');
      await moveAway(dm);
      await dm.waitForFunction(() => !panelEl('panel-notes').classList.contains('show'));
    }],
    ['浮动窗口：点按钮固定；临时展开的窗口避开已固定的窗口', async () => {
      // 「玩家」和「NPC」的按钮上下挨着，默认位置会叠在一起，得靠 findFreeSpot 让开。
      // （笔记和前情太大，1400×900 里本来就排不开，代码按设计退回原位，不能拿来测）
      await dm.click('[data-panel="panel-players"]');
      await dm.waitForFunction(() => isPinned('panel-players') && panelEl('panel-players').classList.contains('show'));
      await dm.hover('[data-panel="panel-npcs"]');
      await dm.waitForSelector('#panel-npcs.show');
      const a = await box(dm, '#panel-players');
      const b = await box(dm, '#panel-npcs');
      const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
      assert(!overlap, `临时展开的「NPC」压在了已固定的「玩家」上：玩家 ${JSON.stringify(a)}，NPC ${JSON.stringify(b)}`);
      await moveAway(dm);
      await dm.waitForFunction(() => !panelEl('panel-npcs').classList.contains('show'));
      assert(await dm.evaluate(() => panelEl('panel-players').classList.contains('show')), '固定的窗口不该跟着收起');
      await closeAllPanels(dm);
    }],
    ['浮动窗口：拖标题栏换位置，按用户名落盘，刷新后回到原位且仍固定', async () => {
      await dm.click('[data-panel="panel-notes"]');
      await dm.waitForFunction(() => isPinned('panel-notes') && panelEl('panel-notes').classList.contains('show'));
      const before = await box(dm, '#panel-notes');
      const h = await box(dm, '#panel-notes .float-panel-header');
      const from = { x: h.x + 40, y: h.y + h.height / 2 };
      await mouseDrag(dm, from, { x: from.x + 150, y: from.y + 60 });
      const after = await box(dm, '#panel-notes');
      assert(near(after.x, before.x + 150) && near(after.y, before.y + 60), `拖动后位置不对：${JSON.stringify(after)}`);
      await waitFor(() => {
        const e = readUiPrefs().layouts?.[DM]?.['panel-notes'];
        return e && e.pinned === true && e.ax && Number.isFinite(e.ox);
      }, 'ui_prefs.json 里记下笔记窗口的锚点和固定状态');
      await dm.reload();
      await dm.waitForFunction(() => hasJoined === true);
      await dm.waitForSelector('#panel-notes.show');
      const restored = await box(dm, '#panel-notes');
      assert(near(restored.x, after.x) && near(restored.y, after.y), `刷新后位置变了：${JSON.stringify(restored)} vs ${JSON.stringify(after)}`);
    }],
    ['浮动窗口：拉边缩放受上下限约束，尺寸落盘，刷新后还原', async () => {
      const before = await box(dm, '#panel-notes');
      const e = await box(dm, '#panel-notes .float-panel-resizer.e');
      const ePt = { x: e.x + e.width / 2, y: e.y + e.height / 2 };
      await mouseDrag(dm, ePt, { x: ePt.x + 120, y: ePt.y });
      const wider = await box(dm, '#panel-notes');
      assert(near(wider.width, before.width + 120), `往右拉 120px 后宽度 ${wider.width}，原来 ${before.width}`);
      assert(near(wider.x, before.x), '拉右边时左边不该动');
      // 左边往右猛拉，宽度应该停在笔记窗口的下限 460，右边不动
      const w = await box(dm, '#panel-notes .float-panel-resizer.w');
      const wPt = { x: w.x + w.width / 2, y: w.y + w.height / 2 };
      await mouseDrag(dm, wPt, { x: wPt.x + 2000, y: wPt.y });
      const narrow = await box(dm, '#panel-notes');
      assert(near(narrow.width, 460), `宽度没停在下限 460：${narrow.width}`);
      assert(near(narrow.x + narrow.width, wider.x + wider.width), '拉左边时右边不该动');
      await waitFor(() => readUiPrefs().layouts?.[DM]?.['panel-notes']?.w === 460, 'ui_prefs.json 记下宽度 460');
      await dm.reload();
      await dm.waitForFunction(() => hasJoined === true);
      await dm.waitForSelector('#panel-notes.show');
      const restored = await box(dm, '#panel-notes');
      assert(near(restored.width, 460) && near(restored.x, narrow.x), `刷新后尺寸/位置不对：${JSON.stringify(restored)}`);
    }],
    ['浮动窗口：视口变窄（等同浏览器缩放）后按贴边锚点还原，不被夹到边上', async () => {
      // 拖到右半边，离右边 100px，锚点变成「贴右」
      const b = await box(dm, '#panel-notes');
      const h = await box(dm, '#panel-notes .float-panel-header');
      const vw = dm.viewportSize().width;
      const dx = (vw - 100 - b.width) - b.x;
      const from = { x: h.x + 40, y: h.y + h.height / 2 };
      await mouseDrag(dm, from, { x: from.x + dx, y: from.y });
      await waitFor(() => readUiPrefs().layouts?.[DM]?.['panel-notes']?.ax === 'right', '锚点变成贴右');
      await dm.setViewportSize({ width: 1100, height: 900 });
      await dm.waitForTimeout(200);
      const after = await box(dm, '#panel-notes');
      assert(near(1100 - (after.x + after.width), 100), `视口变窄后离右边 ${1100 - (after.x + after.width)}px，应该还是 100`);
      await dm.setViewportSize({ width: 1400, height: 900 });
      await dm.waitForTimeout(200);
      const back = await box(dm, '#panel-notes');
      assert(near(back.x, b.x + dx), '视口恢复后没有回到原位');
    }],
    ['浮动窗口：✕ 取消固定并收起；再点一次按钮也能取消固定', async () => {
      await dm.locator('#panel-notes .close-btn').click();
      await dm.waitForFunction(() => !isPinned('panel-notes') && !panelEl('panel-notes').classList.contains('show'));
      await dm.click('[data-panel="panel-notes"]');
      await dm.waitForFunction(() => isPinned('panel-notes'));
      await dm.click('[data-panel="panel-notes"]');
      await dm.waitForFunction(() => !isPinned('panel-notes') && !panelEl('panel-notes').classList.contains('show'));
      await closeAllPanels(dm);
      await closeAllPanels(pl);
    }],

    // ---------- 画布：棋子、画笔、橡皮、撤销重做 ----------
    ['玩家拖动自己的棋子，松手吸附到格子，DM 看到新位置并落盘', async () => {
      const t = await playerToken();
      const from = await toScreen(pl, (t.gridX + 0.5) * 50, (t.gridY + 0.5) * 50);
      const to = await toScreen(pl, (t.gridX + 2.6) * 50, (t.gridY + 0.4) * 50);   // 故意不对齐，验证吸附
      await dragOnCanvas(pl, from, to);
      await dm.waitForFunction(([x, y]) => worldTokensData.some(k => k.color === 'orange' && k.gridX === x && k.gridY === y),
        [t.gridX + 2, t.gridY]);
      await waitFor(() => JSON.parse(readData('world.json') || '{}').tokens?.some(k => k.color === 'orange' && k.gridX === t.gridX + 2),
        'world.json 写入棋子新位置');
    }],
    ['DM 画笔和矩形：玩家看到同一笔画和矩形，并落盘', async () => {
      const t = await playerToken();
      await dm.click('#btn-pen');
      await dragOnCanvas(dm, await toScreen(dm, (t.gridX - 4) * 50, (t.gridY - 2) * 50),
                             await toScreen(dm, (t.gridX - 1) * 50, (t.gridY - 2) * 50));
      await dm.click('#btn-rect');
      await dragOnCanvas(dm, await toScreen(dm, (t.gridX + 3) * 50, (t.gridY - 3) * 50),
                             await toScreen(dm, (t.gridX + 5) * 50, (t.gridY - 1) * 50));
      await pl.waitForFunction(() => worldDrawingsData.length === 1 && worldRectsData.length === 1 &&
        worldDrawingNodes.size === 1 && worldRectNodes.size === 1);
      await waitFor(() => {
        const w = JSON.parse(readData('world.json') || '{}');
        return w.freeDrawings?.length === 1 && w.rects?.length === 1;
      }, 'world.json 写入笔画和矩形');
    }],
    ['DM 橡皮擦掉笔画，玩家那边也没了', async () => {
      const t = await playerToken();
      await dm.click('#btn-eraser');
      const p = await toScreen(dm, (t.gridX - 2.5) * 50, (t.gridY - 2) * 50);
      await dragOnCanvas(dm, p, { x: p.x + 4, y: p.y });
      await pl.waitForFunction(() => worldDrawingsData.length === 0 && worldDrawingNodes.size === 0 && worldRectsData.length === 1);
    }],
    ['撤销 / 重做（Ctrl+Z / Ctrl+Shift+Z）：笔画回来、再消失、再回来', async () => {
      await dm.keyboard.press('Control+z');
      await pl.waitForFunction(() => worldDrawingsData.length === 1 && worldDrawingNodes.size === 1);
      await dm.keyboard.press('Control+Shift+Z');
      await pl.waitForFunction(() => worldDrawingsData.length === 0 && worldDrawingNodes.size === 0);
      await dm.keyboard.press('Control+z');
      await pl.waitForFunction(() => worldDrawingsData.length === 1 && worldDrawingNodes.size === 1);
      await dm.click('#btn-move');
    }],

    // ---------- 地图：上传、拖动（带着里面的东西走）、四角控件 ----------
    ['DM 上传地图：放在视口中央，玩家也加载出来，棋子 / 笔画 / 矩形都在地图范围内', async () => {
      const dataUrl = await dm.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = 400; c.height = 200;
        const g = c.getContext('2d');
        g.fillStyle = '#556b2f';
        g.fillRect(0, 0, 400, 200);
        return c.toDataURL('image/png');
      });
      await dm.setInputFiles('#world-file-input', {
        name: 'smoke-map.png', mimeType: 'image/png', buffer: Buffer.from(dataUrl.split(',')[1], 'base64')
      });
      await pl.waitForFunction(() => placedMapsData.length === 1 && placedMapNodes.size === 1);
      await dm.waitForFunction(() => placedMapNodes.size === 1);
      const wrapped = await dm.evaluate(() => {
        const w = getWrappedObjects(placedMapsData[0]);
        return { tokens: w.tokens.length, drawings: w.freeDrawings.length, rects: w.rects.length };
      });
      assert(wrapped.tokens === 1 && wrapped.drawings === 1 && wrapped.rects === 1,
        `地图没把棋子/笔画/矩形包进去：${JSON.stringify(wrapped)}`);
      await waitFor(() => readData('map_assets.json').length > 100, 'map_assets.json 写入');
    }],
    ['拖动地图（粘滞开）：棋子、矩形、笔画跟着平移同样的格数', async () => {
      const m0 = await playerMap(), t0 = await playerToken(), r0 = await playerRect();
      const p0 = await pl.evaluate(() => worldDrawingsData[0].points.slice(0, 2));
      const from = await mapPoint(dm, 0.15, 0.8);
      await dragOnCanvas(dm, from, { x: from.x + 100, y: from.y + 50 });
      await pl.waitForFunction(x => placedMapsData[0].gridX !== x, m0.gridX);
      const m1 = await playerMap(), dgx = m1.gridX - m0.gridX, dgy = m1.gridY - m0.gridY;
      assert(dgx !== 0 && dgy !== 0, `地图位移不对：${dgx}, ${dgy}`);
      await pl.waitForFunction(([x, y]) => {
        const t = worldTokensData.find(k => k.color === 'orange');
        return t.gridX === x && t.gridY === y;
      }, [t0.gridX + dgx, t0.gridY + dgy]);
      const r1 = await playerRect();
      assert(r1.gridX === r0.gridX + dgx && r1.gridY === r0.gridY + dgy, '矩形没跟着地图走');
      const p1 = await pl.evaluate(() => worldDrawingsData[0].points.slice(0, 2));
      assert(near(p1[0], p0[0] + dgx * 50, 0.01) && near(p1[1], p0[1] + dgy * 50, 0.01), '笔画没跟着地图走');
    }],
    ['左下角粘滞：关掉后拖地图，棋子留在原地；再打开', async () => {
      await hoverMap(dm);
      await dm.locator('.placed-map-bind').click();
      await pl.waitForFunction(() => placedMapsData[0].isBound === false);
      const m0 = await playerMap(), t0 = await playerToken();
      // 往左拖回来：上一步往右挪过，再往右地图会顶到右侧按钮栏底下，缩放手柄就点不到了
      const from = await mapPoint(dm, 0.15, 0.8);
      await dragOnCanvas(dm, from, { x: from.x - 100, y: from.y });
      await pl.waitForFunction(x => placedMapsData[0].gridX !== x, m0.gridX);
      const t1 = await playerToken();
      assert(t1.gridX === t0.gridX && t1.gridY === t0.gridY, '粘滞关掉了棋子还跟着地图走');
      await hoverMap(dm);
      await dm.locator('.placed-map-bind').click();
      await pl.waitForFunction(() => placedMapsData[0].isBound === true);
    }],
    ['右下角缩放手柄：往右拖，地图变宽并吸附到整数格', async () => {
      const m0 = await playerMap();
      await hoverMap(dm);
      const hb = await box(dm, '.placed-map-resize');
      const topmost = await dm.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className, { x: hb.x + hb.width / 2, y: hb.y + hb.height / 2 });
      assert(topmost === 'placed-map-resize', `缩放手柄被挡住了，最上层是 ${topmost}`);
      await mouseDrag(dm, { x: hb.x + hb.width / 2, y: hb.y + hb.height / 2 },
                          { x: hb.x + hb.width / 2 + 120, y: hb.y + hb.height / 2 });
      await pl.waitForFunction(w => placedMapsData[0].gridWidth > w, m0.gridWidth);
      const m1 = await playerMap();
      assert(Number.isInteger(m1.gridWidth), `缩放后格宽不是整数：${m1.gridWidth}`);
    }],
    ['左上角锁定：锁住后删除和缩放按钮隐藏、拖不动；再解锁', async () => {
      await hoverMap(dm);
      await dm.locator('.placed-map-lock').click();
      await pl.waitForFunction(() => placedMapsData[0].isLocked === true);
      await hoverMap(dm);
      assert(await dm.locator('.placed-map-lock').isVisible(), '锁定按钮应该还在');
      assert(await dm.locator('.placed-map-delete').isHidden(), '锁定后删除按钮应该隐藏');
      assert(await dm.locator('.placed-map-resize').isHidden(), '锁定后缩放手柄应该隐藏');
      const m0 = await playerMap();
      const from = await mapPoint(dm, 0.15, 0.8);
      await mouseDrag(dm, from, { x: from.x + 100, y: from.y + 50 });
      await pl.waitForTimeout(500);
      const m1 = await playerMap();
      assert(m1.gridX === m0.gridX && m1.gridY === m0.gridY, '锁定的地图被拖动了');
      await hoverMap(dm);
      await dm.locator('.placed-map-lock').click();
      await pl.waitForFunction(() => placedMapsData[0].isLocked === false);
    }],
    ['右上角删除，再撤销：地图消失后完整回来', async () => {
      await hoverMap(dm);
      await dm.locator('.placed-map-delete').click();
      await pl.waitForFunction(() => placedMapsData.length === 0 && placedMapNodes.size === 0);
      await dm.waitForFunction(() => placedMapsData.length === 0 && placedMapNodes.size === 0);
      await dm.keyboard.press('Control+z');
      await pl.waitForFunction(() => placedMapsData.length === 1 && placedMapNodes.size === 1);
      await dm.waitForFunction(() => placedMapsData.length === 1 && placedMapNodes.size === 1);
    }],

    // ---------- 私聊、登场人物表 ----------
    ['私聊：玩家悄悄话给玩家乙，乙看得到，DM 看不到（刷新后重放历史也一样）', async () => {
      p2 = await openAs(PLAYER2, 'Player');
      await p2.click('#color-modal .color-option:has-text("黄")');
      await pl.waitForFunction(n => rosterData.some(p => p.name === n), PLAYER2);
      const secret = `悄悄话 ${Date.now()}`;
      await sendChat(pl, `@${PLAYER2} ${secret}`);
      // 同一个连接的消息按顺序送达：DM 收到后面这句公开的时，悄悄话要是被广播了也早到了
      await sendChat(pl, '冒烟公开消息');
      await p2.waitForFunction(t => document.getElementById('chat-panel-messages').textContent.includes(t), secret);
      assert((await p2.locator('.panel-private-tag').last().innerText()).includes('私聊给我'), '乙那边没有「私聊给我」标记');
      await dm.waitForFunction(() => document.getElementById('chat-panel-messages').textContent.includes('冒烟公开消息'));
      assert(!(await chatText(dm)).includes(secret), 'DM 看到了玩家之间的悄悄话');
      await waitFor(() => JSON.parse(readData('chat_history.json') || '[]').some(e => e.message?.includes(secret) && e.to === PLAYER2),
        'chat_history.json 写入带 to 的私聊');
      // 刷新 = 重新 join，聊天历史按人过滤后重放
      await dm.reload();
      await dm.waitForFunction(() => hasJoined === true);
      await dm.waitForFunction(() => document.getElementById('chat-panel-messages').textContent.includes('冒烟公开消息'));
      assert(!(await chatText(dm)).includes(secret), 'DM 刷新后，重放的历史里有玩家之间的悄悄话');
      await p2.reload();
      await p2.waitForFunction(() => hasJoined === true);
      await p2.waitForFunction(t => document.getElementById('chat-panel-messages').textContent.includes(t), secret);
    }],
    ['登场人物表：玩家加一行 → DM 收到 → 落盘；DM 删掉 → 玩家那边也没了', async () => {
      await pl.click('[data-panel="panel-notes"]');
      await pl.click('#panel-notes .char-notes-add-btn');
      const row = pl.locator('#char-notes-body tr').last();
      await row.locator('input').fill('冒烟酒保');
      await row.locator('textarea').fill('知道地下室的钥匙在哪');
      await dm.waitForFunction(() => [...document.querySelectorAll('#char-notes-body tr')].some(tr =>
        tr.querySelector('input').value === '冒烟酒保' && tr.querySelector('textarea').value === '知道地下室的钥匙在哪'));
      await waitFor(() => readData('characters_notes.json').includes('知道地下室的钥匙在哪'), 'characters_notes.json 写入');
      await dm.click('[data-panel="panel-notes"]');
      await dm.locator('#char-notes-body tr').filter({ has: dm.locator('input[value="冒烟酒保"]') })
        .locator('.char-notes-remove-btn').click();
      await pl.waitForFunction(() => document.querySelectorAll('#char-notes-body tr').length === 0);
      await waitFor(() => readData('characters_notes.json') === '[]', 'characters_notes.json 删空');
      await closeAllPanels(dm);
      await closeAllPanels(pl);
    }],

    // ---------- 角色卡、血条 ----------
    ['角色卡：玩家编辑自己的卡（护甲、力量）并保存 → 落盘；DM 打开同一张卡看到新值', async () => {
      await pl.click('[data-panel="panel-character"]');
      await pl.waitForFunction(n => document.getElementById('char-sheet').classList.contains('visible') &&
        document.getElementById('char-name').value === n, PLAYER);
      await pl.click('#char-edit-btn');
      await pl.fill('#char-ac', '15');
      await pl.fill('#attr-str', '2');
      await pl.click('#char-save-btn');
      await waitFor(() => readCards()[PLAYER]?.ac === 15 && readCards()[PLAYER].attributes.strength === 2,
        'characters.json 写入新的护甲和力量');
      await dm.click('[data-panel="panel-character"]');
      await dm.locator('#char-list-items .char-open').filter({ hasText: new RegExp(`^📋 ${PLAYER}$`) }).click();
      await dm.waitForFunction(() => document.getElementById('char-ac').value === '15' &&
        document.getElementById('attr-str').value === '2');
      await closeAllPanels(pl);
    }],
    ['血条：玩家点 − / +，血条和文件跟着变，DM 正在看的这张卡同步；DM 自己没有血条', async () => {
      const hpIs = s => pl.waitForFunction(s => document.getElementById('hp-bar-text').textContent === s, s);
      await hpIs('10 / 10');
      await pl.click('#hp-minus');
      await hpIs('9 / 10');
      await waitFor(() => readCards()[PLAYER]?.hp.cur === 9, 'characters.json 里血量变成 9');
      await dm.waitForFunction(() => document.getElementById('char-hp-cur').value === '9');
      await pl.click('#hp-plus');
      await hpIs('10 / 10');
      await dm.waitForFunction(() => document.getElementById('char-hp-cur').value === '10');
      assert(!(await dm.evaluate(() => document.getElementById('hp-hud').classList.contains('show'))), 'DM 不该有血条');
    }],
    ['删除角色卡：DM 新建一张再删，第一下只变成「确认删除？」，第二下才删；玩家的名单跟着更新', async () => {
      const TEMP = '冒烟临时卡';
      await dm.click('#new-char-btn');
      await dm.fill('#char-name', TEMP);
      await dm.click('#char-save-btn');
      await waitFor(() => TEMP in readCards(), 'characters.json 写入新卡');
      await pl.click('[data-panel="panel-character"]');   // 打开面板才拉名单
      await pl.waitForFunction(t => [...document.querySelectorAll('#char-select option')].some(o => o.value === t), TEMP);
      const del = dm.locator('#char-list-items .char-list-item').filter({ hasText: TEMP }).locator('.char-del');
      await del.click();
      assert((await del.innerText()) === '确认删除？', `第一下之后按钮是「${await del.innerText()}」`);
      await dm.waitForTimeout(300);
      assert(TEMP in readCards(), '只点了一下就删了');
      await del.click();
      await waitFor(() => !(TEMP in readCards()), 'characters.json 删掉临时卡');
      await pl.waitForFunction(t => ![...document.querySelectorAll('#char-select option')].some(o => o.value === t), TEMP);
      assert(PLAYER in readCards(), '删临时卡把别的卡也删了');
      await closeAllPanels(dm);
      await closeAllPanels(pl);
    }],

    // ---------- NPC、迷雾 ----------
    ['NPC：DM 放一个 → 玩家看得到并落盘；拖动吸附 → 玩家看到新位置；双击删除', async () => {
      await dm.click('[data-panel="panel-npcs"]');
      await dm.click('#panel-npcs .npc-color[title="红色"]');
      await pl.waitForFunction(() => worldNpcsData.length === 1 && worldNpcNodes.size === 1);
      await waitFor(() => readWorld().npcs?.length === 1, 'world.json 写入 NPC');
      await closeAllPanels(dm);
      const n = await dm.evaluate(() => ({ ...worldNpcsData[0] }));
      const from = await toScreen(dm, (n.gridX + 0.5) * 50, (n.gridY + 0.5) * 50);
      assert(await konvaTopIs(dm, from, 'worldNpcNodes.get(worldNpcsData[0].id)'), 'NPC 被别的东西压着，点不到');
      const to = await toScreen(dm, (n.gridX + 2.4) * 50, (n.gridY + 1.3) * 50);   // 故意不对齐，验证吸附
      await dragOnCanvas(dm, from, to);
      await pl.waitForFunction(([x, y]) => worldNpcsData[0]?.gridX === x && worldNpcsData[0]?.gridY === y, [n.gridX + 2, n.gridY + 1]);
      await waitFor(() => readWorld().npcs?.[0]?.gridX === n.gridX + 2, 'world.json 写入 NPC 新位置');
      const at = await toScreen(dm, (n.gridX + 2.5) * 50, (n.gridY + 1.5) * 50);
      await dm.mouse.dblclick(at.x, at.y);
      await pl.waitForFunction(() => worldNpcsData.length === 0 && worldNpcNodes.size === 0);
      await waitFor(() => readWorld().npcs?.length === 0, 'world.json 删掉 NPC');
    }],
    ['迷雾：DM 拉一块 → 玩家那边不透明、DM 半透明，并落盘；DM 双击删掉', async () => {
      await dm.click('#btn-fog');
      const n = await dm.evaluate(() => {   // 放在地图左边，避开棋子、笔画和地图四角的按钮
        const m = [...placedMapNodes.values()][0];
        return { x: m.x(), y: m.y() };
      });
      const a = await toScreen(dm, n.x - 200, n.y);
      const b = await toScreen(dm, n.x - 60, n.y + 100);
      await dragOnCanvas(dm, a, b);
      await pl.waitForFunction(() => worldFogData.length === 1 && worldFogNodes.size === 1);
      await waitFor(() => readWorld().fogRects?.length === 1, 'world.json 写入迷雾');
      const plOpacity = await pl.evaluate(() => [...worldFogNodes.values()][0].opacity());
      const dmOpacity = await dm.evaluate(() => [...worldFogNodes.values()][0].opacity());
      assert(plOpacity > 0.95, `玩家那边的迷雾应该不透明，opacity=${plOpacity}`);
      assert(dmOpacity < 0.9, `DM 那边的迷雾应该半透明，opacity=${dmOpacity}`);
      await dm.click('#btn-move');
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      assert(await konvaTopIs(dm, mid, '[...worldFogNodes.values()][0]'), '迷雾被别的东西压着，双击不到');
      await dm.mouse.dblclick(mid.x, mid.y);
      await pl.waitForFunction(() => worldFogData.length === 0 && worldFogNodes.size === 0);
      await waitFor(() => readWorld().fogRects?.length === 0, 'world.json 删掉迷雾');
    }],

    // ---------- 退出 ----------
    ['退出：玩家乙点「退出」立刻离开（不等宽限期）：DM 看到离开消息，名单、棋子、颜色都释放', async () => {
      await p2.click('[data-panel="panel-players"]');
      await p2.click('#panel-players button[data-color="yellow"]');
      await dm.waitForFunction(() => worldTokensData.some(t => t.color === 'yellow'));
      const yellowTaken = want => pl.waitForFunction(want =>
        document.querySelector('.color-option[onclick*="yellow"]').classList.contains('taken') === want, want);
      await yellowTaken(true);
      await closeAllPanels(p2);
      p2.once('dialog', d => d.accept());   // 「确定要退出游戏吗？」
      await p2.click('#exit-btn');
      await p2.waitForURL(`${BASE}/`);
      await dm.waitForFunction(n => !rosterData.some(p => p.name === n), PLAYER2);
      await dm.waitForFunction(n => document.getElementById('chat-panel-messages').textContent.includes(`${n} 离开了游戏`), PLAYER2);
      await dm.waitForFunction(() => !worldTokensData.some(t => t.color === 'yellow'));
      await yellowTaken(false);
      await waitFor(() => !readWorld().tokens?.some(t => t.color === 'yellow'), 'world.json 删掉乙的棋子');
    }],

    ['所有页面都没有未捕获的 JS 异常', async () => {
      const errs = [...dm.errors.map(e => `DM: ${e}`), ...pl.errors.map(e => `玩家: ${e}`),
                    ...(p2?.errors || []).map(e => `玩家乙: ${e}`)];
      if (errs.length) throw new Error(errs.join('\n'));
    }],
    // 最后一步：会把服务端关掉
    ['服务端收到 SIGTERM（每次部署都会）时，还在 500ms 防抖里的写入先落盘，且不留临时文件', async () => {
      await dm.evaluate(() => socket.emit('uiPrefs:save', { penColor: '#123456' }));
      await dm.waitForTimeout(50);   // 让服务端收到，但远没到 500ms 防抖
      const exited = new Promise(r => server.once('exit', r));
      server.kill('SIGTERM');
      await exited;
      assert(readUiPrefs().penColor === '#123456', 'SIGTERM 之后 ui_prefs.json 里没有刚改的画笔颜色');
      const leftovers = fs.readdirSync(path.join(dataDir, 'data')).filter(f => f.endsWith('.tmp'));
      assert(!leftovers.length, `残留临时文件：${leftovers.join('、')}`);
    }]
  ];

  for (const [name, fn] of steps) {
    try {
      await fn();
      console.log(`✓ ${name}`);
    } catch (err) {
      // playwright 的超时报错不说是哪一句在等，补上本文件里的行号
      const where = (err.stack || '').split('\n').find(l => l.includes('smoke.js:') && !l.includes('at assert '))?.trim() || '';
      console.error(`✗ ${name}\n  ${err.message.split('\n').join('\n  ')}\n  ${where}`);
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
