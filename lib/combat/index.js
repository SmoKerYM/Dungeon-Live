/**
 * 「战斗轮」功能的唯一对外入口。
 *
 * 状态：{ active, ac, revealAc }——整场战斗只有一个怪物 AC（用户 2026-12-12 定），
 *       场上有几种怪时 DM 口头改成当前要打的那只。落盘到 combat.json，部署重启不丢。
 *
 * 负责：combat:* 的 socket 事件、DM 的战斗口令解析（语音 / 聊天框 @ai 共用）、
 *       命中投与怪物 AC 的比对、AC 未公开时把玩家那份数据里的 AC 抹掉。
 * 不负责：掷骰（lib/voice-roll/dice.js）、卡片渲染（public/combat/、game.html）。
 *
 * 谁调用：server.js 启动时 createCombat({...}) 一次，connection 里 combat.register(socket, {getPlayer})；
 *         lib/voice-roll/index.js 通过 deps.combat 调 handleDmText / judgeAttack / emitDiceResult。
 * 依赖：所有外部配置由参数注入，绝不 require('../../server')。
 *
 * Socket 事件：
 *   Client → Server（全部仅 DM）
 *     combat:start                 进入战斗轮
 *     combat:end                   结束战斗轮
 *     combat:setAc    { ac }       设置 / 修改怪物 AC（1~40）
 *     combat:setReveal { reveal }  让不让玩家知道怪物 AC
 *   Server → Client
 *     combat:sync     { active, ac, acSet, revealAc }   按身份裁剪：AC 未公开时玩家拿到的 ac 是 null
 */

const fs = require('fs');
const path = require('path');

const MIN_AC = 1;
const MAX_AC = 40;

/** 中文数字（0~99）→ 整数。ASR 有时写「十五」有时写「15」，两种都要认 */
const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function cnToInt(s) {
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  const i = s.indexOf('十');
  if (i === -1) return s.length === 1 && s in CN_DIGITS ? CN_DIGITS[s] : null;
  const tens = i === 0 ? 1 : CN_DIGITS[s.slice(0, i)];
  const ones = i === s.length - 1 ? 0 : CN_DIGITS[s.slice(i + 1)];
  if (tens === undefined || ones === undefined || s.length > 3) return null;
  return tens * 10 + ones;
}

const NUM_RE = '(\\d{1,2}|[零〇一二两三四五六七八九十]{1,3})';
/** 「怪物AC15」「AC改成十八」「护甲等级 12」「防御16」都认；AC 和数字之间允许夹几个字 */
const AC_RE = new RegExp(`(?:ac|护甲等级|护甲|防御等级|防御)[^\\d零〇一二两三四五六七八九十]{0,6}${NUM_RE}`, 'i');
const END_WORDS = ['结束战斗', '战斗结束', '退出战斗', '脱战', '战斗轮结束', '结束战斗轮'];
const START_WORDS = ['战斗开始', '开始战斗', '进入战斗', '战斗轮', '开战'];
const HIDE_WORDS = ['隐藏ac', '不公开ac', '别让玩家知道', '不让玩家知道', '不告诉玩家'];
const REVEAL_WORDS = ['公开ac', '告诉玩家ac', '让玩家知道', '告诉玩家'];

/**
 * 解析 DM 的一句话，可能同时含多条口令（「进入战斗，怪物 AC 15」）。
 * 只走规则，不调 LLM：口令就这几种，规则判不出来就让 DM 换个说法，比猜错强。
 *
 * @param {string} text
 * @returns {Array<{action: 'start'|'end'|'setAc'|'reveal', ac?: number, reveal?: boolean}>} 空数组 = 没听懂
 */
function parseDmCommand(text) {
  const t = String(text || '').toLowerCase().replace(/\s+/g, '').replace(/[，。,.！!？?、]/g, '');
  const has = words => words.some(w => t.includes(w));
  // 「结束战斗轮」里含「战斗轮」，所以先判结束；说了结束就不再看别的
  if (has(END_WORDS)) return [{ action: 'end' }];

  const actions = [];
  if (has(START_WORDS)) actions.push({ action: 'start' });
  const m = AC_RE.exec(t);
  if (m) {
    const ac = cnToInt(m[1]);
    if (ac !== null) actions.push({ action: 'setAc', ac });
  }
  // 先判「不让」：「不让玩家知道」里含「让玩家知道」
  if (has(HIDE_WORDS)) actions.push({ action: 'reveal', reveal: false });
  else if (has(REVEAL_WORDS)) actions.push({ action: 'reveal', reveal: true });
  return actions;
}

/**
 * 命中判定（本桌按 5e）：天然 20 必定命中、天然 1 必定未命中，其余 总值 >= AC 算命中。
 * @param {number} kept 采用的那颗 d20
 * @param {number} total 命中投总值
 * @param {number} ac
 * @returns {boolean}
 */
function isHit(kept, total, ac) {
  if (kept === 20) return true;
  if (kept === 1) return false;
  return total >= ac;
}

/**
 * @param {object} opts
 * @param {import('socket.io').Server} opts.io
 * @param {string} opts.filePath combat.json 路径（生产环境在 Render 持久盘 /data）
 * @param {(socketId: string) => ({role: string}|undefined)} opts.getPlayerBySocketId 按 socket 取身份，用于按身份裁剪广播
 */
function createCombat({ io, filePath, getPlayerBySocketId }) {
  let state = load();

  function load() {
    try {
      if (fs.existsSync(filePath)) {
        const d = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return { active: !!d.active, ac: Number.isInteger(d.ac) ? d.ac : null, revealAc: !!d.revealAc };
      }
    } catch (err) {
      console.error('读取战斗轮状态失败:', err);
    }
    return { active: false, ac: null, revealAc: false };
  }

  // 状态很小、改得也不频繁，直接同步写，不防抖
  function save() {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(state), 'utf8');
    } catch (err) {
      console.error('保存战斗轮状态失败:', err);
    }
  }

  /** 按身份裁剪：AC 未公开时玩家只知道「设了」，不知道是多少 */
  function viewFor(role) {
    const canSee = role === 'DM' || state.revealAc;
    return { active: state.active, ac: canSee ? state.ac : null, acSet: state.ac !== null, revealAc: state.revealAc };
  }

  /** 给每个在线 socket 发它那份；用 sockets 而不是 io.emit，因为 DM 和玩家看到的 AC 不一样 */
  function emitPerRole(event, makePayload) {
    for (const [id, s] of io.sockets.sockets) {
      const p = getPlayerBySocketId(id);
      if (p) s.emit(event, makePayload(p.role));
    }
  }

  function broadcast() {
    emitPerRole('combat:sync', viewFor);
  }

  /**
   * 执行一组口令。返回给 DM 看的中文回执（多条用「，」连起来）。
   * @param {Array<object>} actions parseDmCommand 的结果，或按钮直接构造的单条
   * @returns {string}
   */
  function apply(actions) {
    const notes = [];
    for (const a of actions) {
      if (a.action === 'start') {
        // 已经在战斗中就不重置（「战斗轮里怪物 AC 改成 18」也含「战斗轮」）
        if (state.active) continue;
        state = { active: true, ac: null, revealAc: false };
        notes.push('战斗开始');
      } else if (a.action === 'end') {
        state = { active: false, ac: null, revealAc: false };
        notes.push('战斗结束');
      } else if (a.action === 'setAc') {
        if (!state.active) { notes.push('还没进入战斗轮，先说「战斗开始」'); continue; }
        if (!Number.isInteger(a.ac) || a.ac < MIN_AC || a.ac > MAX_AC) {
          notes.push(`怪物 AC 要在 ${MIN_AC}~${MAX_AC} 之间`);
          continue;
        }
        state.ac = a.ac;
        notes.push(`怪物 AC 设为 ${a.ac}`);
      } else if (a.action === 'reveal') {
        if (!state.active) continue;
        state.revealAc = !!a.reveal;
        notes.push(a.reveal ? '已向玩家公开怪物 AC' : '已对玩家隐藏怪物 AC');
      }
    }
    save();
    broadcast();
    return notes.join('，');
  }

  /**
   * DM 的语音 / @ai 文本入口。
   * @param {string} text
   * @returns {string|null} 回执；null = 没听懂
   */
  function handleDmText(text) {
    const actions = parseDmCommand(text);
    return actions.length ? apply(actions) : null;
  }

  /**
   * 命中投出来之后调用：战斗中且 DM 设了 AC 才判，否则返回 null（照常投，不判命中）。
   * acHidden 是掷骰那一刻的快照：之后 DM 再公开，老卡片也不会补上 AC。
   * @returns {null | {hit: boolean, ac: number, acHidden: boolean}}
   */
  function judgeAttack(kept, total) {
    if (!state.active || state.ac === null) return null;
    return { hit: isHit(kept, total, state.ac), ac: state.ac, acHidden: !state.revealAc };
  }

  /** 掷骰条目给某个身份看的版本：AC 未公开时玩家那份抹掉数值，只留命中与否 */
  function redactEntry(entry, role) {
    const hc = entry && entry.hitCheck;
    if (!hc || !hc.acHidden || role === 'DM') return entry;
    return { ...entry, hitCheck: { hit: hc.hit, ac: null, acHidden: true } };
  }

  /** 广播 dice:result：带未公开 AC 的按身份裁剪，其余照旧 io.emit */
  function emitDiceResult(payload) {
    if (payload.hitCheck && payload.hitCheck.acHidden) {
      emitPerRole('dice:result', role => redactEntry(payload, role));
    } else {
      io.emit('dice:result', payload);
    }
  }

  function register(socket, { getPlayer }) {
    const dmOnly = fn => (data) => {
      if (getPlayer()?.role !== 'DM') return;
      fn(data || {});
    };
    socket.on('combat:start', dmOnly(() => apply([{ action: 'start' }])));
    socket.on('combat:end', dmOnly(() => apply([{ action: 'end' }])));
    socket.on('combat:setAc', dmOnly(d => {
      const msg = apply([{ action: 'setAc', ac: Number(d.ac) }]);
      // 越界之类的失败要让 DM 知道，成功的话 banner 自己会变
      if (!msg.startsWith('怪物 AC 设为')) socket.emit('voice:error', { message: msg });
    }));
    socket.on('combat:setReveal', dmOnly(d => apply([{ action: 'reveal', reveal: !!d.reveal }])));
  }

  return { register, viewFor, handleDmText, judgeAttack, redactEntry, emitDiceResult };
}

module.exports = { createCombat, parseDmCommand, isHit, cnToInt };
