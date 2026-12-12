const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');
// 语音掷骰：全部实现在 lib/voice-roll/ 下，这里只做接线（依赖由参数注入）
const { registerVoiceRollHandlers, isVoiceRollEnabled } = require('./lib/voice-roll');
// 前情提要：全部实现在 lib/recap/ 下，这里只做接线
const { createRecap } = require('./lib/recap');
// 战斗轮：全部实现在 lib/combat/ 下，这里只做接线
const { createCombat } = require('./lib/combat');
// 骰子 reaction 列表和前端共用（浏览器那边由 /shared 静态挂出同一个文件）
const { DICE_REACTIONS } = require('./shared/dice-card');

// 环境变量与数据文件路径都在 lib/config.js；读写盘都走 lib/store.js（原子写 + 防抖 + 退出前落盘）
const { PORT, FILES, PROTECTED_CHARACTERS, DISCONNECT_GRACE_MS, DEEPSEEK, ASR } = require('./lib/config');
const store = require('./lib/store');
// 角色卡 AI 一句话总结（DeepSeek）：指纹、prompt、调用都在 lib/characters/summary.js
const { characterFingerprint, generateCharacterSummary } = require('./lib/characters/summary');

// 聊天历史最大保留条数
const MAX_CHAT_HISTORY = 100;
// 撤销/重做栈最大长度
const MAX_UNDO_STACK = 20;

// 追加一条聊天/骰子记录到历史（自动截断 + 防抖落盘）
function appendChatHistory(entry) {
  gameState.chatHistory.push(entry);
  if (gameState.chatHistory.length > MAX_CHAT_HISTORY) {
    gameState.chatHistory.splice(0, gameState.chatHistory.length - MAX_CHAT_HISTORY);
  }
  scheduleChatHistorySave();
}

// 历史条目原地改动（例如 reaction）之后也走同一个防抖落盘
function scheduleChatHistorySave() {
  store.scheduleJson(FILES.chatHistory, () => gameState.chatHistory);
}

// 读取所有角色卡（每次现读文件，卡不多）
function loadCharacters() {
  return store.readJson(FILES.characters, {});
}

// 保存角色卡
function saveCharacter(characterData) {
  const characters = loadCharacters();
  const isNew = !characters[characterData.name];
  characters[characterData.name] = characterData;
  const err = store.writeJson(FILES.characters, characters, { pretty: true });
  return err ? { success: false, error: err.message } : { success: true, isNew };
}

// 删除指定角色卡（仅 DM 会走到这里）。删掉的是文件里的一整条，收不回来
function deleteCharacter(name) {
  const characters = loadCharacters();
  if (!characters[name]) return { success: false, error: '角色卡不存在' };
  delete characters[name];
  const err = store.writeJson(FILES.characters, characters, { pretty: true });
  return err ? { success: false, error: err.message } : { success: true };
}

// 获取角色卡名称列表
function getCharacterNames() {
  const characters = loadCharacters();
  return Object.keys(characters);
}

// 获取指定角色卡
function getCharacter(name) {
  const characters = loadCharacters();
  return characters[name] || null;
}

// 根据玩家名获取角色卡 HP
function getCharacterHP(playerName) {
  const character = getCharacter(playerName);
  if (character && character.hp) {
    return { cur: character.hp.cur, max: character.hp.max };
  }
  return null;
}

// 读取世界状态，并给老存档补上缺的字段
function loadWorld() {
  const data = store.readJson(FILES.world, null);
  if (!data) return { placedMaps: [], tokens: [], npcs: [], freeDrawings: [], rects: [], fogRects: [] };
  if (!Array.isArray(data.tokens)) data.tokens = [];
  if (!Array.isArray(data.npcs)) data.npcs = [];
  if (!Array.isArray(data.freeDrawings)) data.freeDrawings = [];
  if (!Array.isArray(data.rects)) data.rects = [];
  if (!Array.isArray(data.fogRects)) data.fogRects = [];
  // 兼容旧存档：补全 isBound 字段（默认 true）
  if (Array.isArray(data.placedMaps)) {
    data.placedMaps = data.placedMaps.map(m => ({ ...m, isBound: m.isBound ?? true }));
  }
  return data;
}

// 延迟保存世界状态（500ms 防抖）
function scheduleWorldSave() {
  store.scheduleJson(FILES.world, () => gameState.world);
}

// 撤销/重做栈（仅 DM，内存，重启后清空）
let undoStack = [];
let redoStack = [];

// 在 world mutation 前调用：保存快照 + 清空 redoStack
function pushWorldUndo() {
  undoStack.push(JSON.parse(JSON.stringify(gameState.world)));
  if (undoStack.length > MAX_UNDO_STACK) undoStack.shift();
  redoStack = [];
}

// 构建当前在线名单（供客户端 @ 私聊建议框和头像使用）
function buildRoster() {
  return Array.from(gameState.players.values()).map(p => ({
    name: p.name,
    role: p.role,
    color: p.color,
    online: p.online !== false
  }));
}

// 按玩家名查找 socketId（同名多连接时全部返回）
function findSocketIdsByName(name) {
  const ids = [];
  gameState.players.forEach((p, socketId) => {
    if (p.name === name) ids.push(socketId);
  });
  return ids;
}

// 判断一条聊天历史对指定用户是否可见（私聊仅收发双方可见）
function isChatEntryVisibleTo(entry, name) {
  if (!entry.to) return true;
  return entry.name === name || entry.to === name;
}

// socketId -> 宽限期计时器
const leaveTimers = new Map();

// 浮动窗口布局按用户名持久化（项目没有账号系统，名字就是身份）
function scheduleUiPrefsSave() {
  store.scheduleJson(FILES.uiPrefs, () => gameState.uiPrefs);
}

function getLayoutFor(name) {
  return (gameState.uiPrefs.layouts && gameState.uiPrefs.layouts[name]) || {};
}

// 已被占用的颜色（含宽限期内掉线的玩家，避免颜色被顶掉）
function getTakenColors() {
  const taken = [];
  gameState.players.forEach(p => {
    if (p.color) taken.push(p.color);
  });
  return taken;
}

// 宽限期内同名同角色重连：接管旧会话（保留颜色和棋子），返回旧记录
function takeOverPreviousSession(socketId, name, role) {
  for (const [oldId, p] of gameState.players) {
    if (oldId === socketId) continue;
    if (p.online === false && p.name === name && p.role === role) {
      clearTimeout(leaveTimers.get(oldId));
      leaveTimers.delete(oldId);
      gameState.players.delete(oldId);
      return p;
    }
  }
  return null;
}

// 真正把玩家移出房间：宽限期到期，或玩家主动退出
function finalizePlayerLeave(socketId, reason) {
  const player = gameState.players.get(socketId);
  if (!player) return;

  clearTimeout(leaveTimers.get(socketId));
  leaveTimers.delete(socketId);
  console.log(`${player.role} "${player.name}" ${reason}`);

  if (gameState.dm?.socketId === socketId) {
    gameState.dm = null;
    io.emit('dmLeft');
  }

  // 删除该玩家的棋子并广播
  const leftColor = player.color;
  if (leftColor) {
    const tokenIdx = gameState.world.tokens.findIndex(t => t.color === leftColor);
    if (tokenIdx !== -1) {
      gameState.world.tokens.splice(tokenIdx, 1);
      scheduleWorldSave();
      io.emit('token:remove', leftColor);
    }
  }

  gameState.players.delete(socketId);

  io.emit('playerLeft', { name: player.name, role: player.role, color: leftColor });
  io.emit('takenColors', getTakenColors());
  io.emit('roster:sync', buildRoster());
}

const app = express();
const server = createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 50 * 1024 * 1024, // 50MB - 支持大尺寸地图图片
  pingTimeout: 60000,
  transports: ['websocket'] // 强制 WebSocket，避免 HTTP polling 被浏览器后台节流断线
});

// 静态文件服务
const staticOptions = {
  setHeaders(res, filePath) {
    // 绝大部分 CSS/JS 都内联在 HTML 里，HTML 一旦被缓存，等于整个前端被冻在旧版本。
    // 独立的 .js / .css 同理：被启发式缓存住，玩家拿到的就是旧版前端。
    // no-cache 只是要求每次带 ETag 回源校验，内容没变仍走 304，开销很小。
    if (/\.(html|js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  }
};
app.use(express.static(path.join(__dirname, 'public'), staticOptions));
// 前后端共用的纯数据 / 纯函数（服务端直接 require 同一批文件）
app.use('/shared', express.static(path.join(__dirname, 'shared'), staticOptions));

// 游戏状态存储
const gameState = {
  dm: null,           // 当前 DM 信息
  players: new Map(), // socketId -> { name, color, role }
  notes: store.readText(FILES.notes, ''),                // 共享笔记
  characterNotes: store.readJson(FILES.characterNotes, []), // 登场人物记录 [{name, info}]
  chatHistory: store.readJson(FILES.chatHistory, []),     // 聊天 + 骰子历史（最多 100 条）
  mapAssets: store.readJson(FILES.mapAssets, {}),         // 地图图片资产 { assetId: { base64, originalWidth, originalHeight } }
  world: loadWorld(),                                     // 世界状态 { placedMaps, tokens, npcs, freeDrawings, rects, fogRects }
  // UI 偏好 { penColor, rectColor, layouts: { 用户名: { 面板id: {x,y,pinned} } } }
  uiPrefs: store.readJson(FILES.uiPrefs, { penColor: '#cc0000', rectColor: '#cc0000', layouts: {} }),
};

// 前情提要：DM 口述 → ASR 转写 → DeepSeek 总结。数据与状态都在 lib/recap 里，
// 复用语音掷骰的 ASR 配置和角色卡总结的 DeepSeek 配置
const recap = createRecap({
  io,
  filePath: FILES.recap,
  deepseek: DEEPSEEK,
  asr: ASR
});

// 战斗轮：DM 口令 / 怪物 AC / 命中判定。AC 未公开时要按身份裁剪广播，所以要能按 socket 查身份
const combat = createCombat({
  io,
  filePath: FILES.combat,
  getPlayerBySocketId: (id) => gameState.players.get(id)
});

/** 骰子卡片能用的 reaction（和前端共用 shared/dice-card.js 那一份） */
const DICE_REACTION_EMOJIS = DICE_REACTIONS.map(r => r.emoji);

// Socket.IO 连接处理
io.on('connection', (socket) => {
  console.log(`用户连接: ${socket.id}`);

  // 用户加入游戏
  socket.on('join', ({ name, role, password }) => {
    // DM 密码验证
    if (role === 'DM') {
      if (password !== '12138') {
        socket.emit('joinError', '管理员密码错误');
        return;
      }
      // 检查是否已有 DM（宽限期内掉线的 DM 允许自己重连回来）
      const dmSocketId = gameState.dm?.socketId;
      const existingDm = dmSocketId ? gameState.players.get(dmSocketId) : null;
      if (existingDm && dmSocketId !== socket.id && existingDm.name !== name) {
        socket.emit('joinError', '已有 DM 在房间中');
        return;
      }
      gameState.dm = { socketId: socket.id, name };
    }

    // 宽限期内重连则接管旧会话，保留颜色（棋子本就没被删）
    const previous = takeOverPreviousSession(socket.id, name, role);

    // 保存玩家信息
    gameState.players.set(socket.id, {
      name,
      role,
      color: previous ? previous.color : null,
      online: true
    });

    // 获取已被占用的颜色
    const takenColors = [];
    gameState.players.forEach(p => {
      if (p.color) takenColors.push(p.color);
    });

    // 获取玩家列表时附带角色卡 HP
    const playersWithHP = Array.from(gameState.players.values()).map(p => ({
      ...p,
      characterHP: p.color ? getCharacterHP(p.name) : null
    }));

    // 发送加入成功和当前游戏状态
    socket.emit('joinSuccess', {
      role,
      name,
      dmName: gameState.dm?.name || null,
      takenColors,
      // 服务端没配 ASR key 时前端直接禁用麦克风按钮
      voiceRollEnabled: isVoiceRollEnabled({ asr: ASR }),
      // 不可删除的角色卡，前端据此把 ✕ 换成锁
      protectedCharacters: PROTECTED_CHARACTERS,
      uiPrefs: role === 'DM' ? gameState.uiPrefs : undefined,
      layout: getLayoutFor(name),
      combat: combat.viewFor(role),
      gameState: {
        players: playersWithHP,
        notes: gameState.notes,
        characterNotes: gameState.characterNotes,
        // AC 未公开时，玩家那份历史里的命中投抹掉 AC 数值
        chatHistory: gameState.chatHistory.filter(e => isChatEntryVisibleTo(e, name))
          .map(e => combat.redactEntry(e, role)),
        world: gameState.world
      }
    });

    // 广播给其他人（宽限期内的重连是静默的，不刷系统消息）
    if (!previous) {
      socket.broadcast.emit('playerJoined', {
        name,
        role,
        dmName: gameState.dm?.name || null
      });
    }

    // 广播最新在线名单（供 @ 私聊建议框使用）
    io.emit('roster:sync', buildRoster());

    console.log(`${role} "${name}" 加入游戏`);
  });

  // 玩家选择颜色
  socket.on('selectColor', (color) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;

    // 检查颜色是否被「别人」占用（自己重连补发同一颜色时应放行）
    const takenByOthers = [];
    gameState.players.forEach((p, socketId) => {
      if (p.color && socketId !== socket.id) takenByOthers.push(p.color);
    });
    if (takenByOthers.includes(color)) {
      socket.emit('colorError', '该颜色已被其他玩家选择');
      return;
    }

    player.color = color;
    // 广播时附带角色卡 HP
    const characterHP = getCharacterHP(player.name);
    io.emit('colorSelected', { socketId: socket.id, name: player.name, color, characterHP });
    // 广播更新已占用颜色
    io.emit('takenColors', getTakenColors());
    // 头像颜色随之变化，同步名单
    io.emit('roster:sync', buildRoster());
  });

  // 棋子生成 (DM 可生成所有，玩家只能生成自己的)
  socket.on('token:spawn', ({ color, gridX, gridY }) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;
    if (player.role === 'Player' && player.color !== color) return;

    pushWorldUndo();
    // 同颜色只保留一个棋子
    const idx = gameState.world.tokens.findIndex(t => t.color === color);
    if (idx !== -1) gameState.world.tokens.splice(idx, 1);
    gameState.world.tokens.push({ id: color, color, gridX, gridY });
    io.emit('token:spawn', { color, gridX, gridY });
    scheduleWorldSave();
  });

  // 棋子移动 (DM 可移动所有，玩家只能移动自己的)
  socket.on('token:move', ({ color, gridX, gridY }) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;
    if (player.role === 'Player' && player.color !== color) return;

    pushWorldUndo();
    const token = gameState.world.tokens.find(t => t.color === color);
    if (token) { token.gridX = gridX; token.gridY = gridY; }
    io.emit('token:move', { color, gridX, gridY });
    scheduleWorldSave();
  });

  // 清除所有棋子 (仅 DM)
  socket.on('token:clearAll', () => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;

    pushWorldUndo();
    gameState.world.tokens = [];
    io.emit('token:clearAll');
    scheduleWorldSave();
  });

  // NPC 生成 (仅 DM)
  socket.on('npc:spawn', ({ id, gridX, gridY, color }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;

    pushWorldUndo();
    const npcColor = color || '#7f8c8d';
    gameState.world.npcs.push({ id, gridX, gridY, color: npcColor });
    io.emit('npc:spawn', { id, gridX, gridY, color: npcColor });
    scheduleWorldSave();
  });

  // NPC 移动 (仅 DM)
  socket.on('npc:move', ({ id, gridX, gridY }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;

    pushWorldUndo();
    const npc = gameState.world.npcs.find(n => n.id === id);
    if (npc) { npc.gridX = gridX; npc.gridY = gridY; }
    io.emit('npc:move', { id, gridX, gridY });
    scheduleWorldSave();
  });

  // NPC 删除 (仅 DM)
  socket.on('npc:remove', (id) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;

    pushWorldUndo();
    const idx = gameState.world.npcs.findIndex(n => n.id === id);
    if (idx !== -1) gameState.world.npcs.splice(idx, 1);
    io.emit('npc:remove', id);
    scheduleWorldSave();
  });

  // 清除所有 NPC (仅 DM)
  socket.on('npc:clearAll', () => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;

    pushWorldUndo();
    gameState.world.npcs = [];
    io.emit('npc:clearAll');
    scheduleWorldSave();
  });

  // 语音掷骰（voice:*）。实现在 lib/voice-roll/，这里只注入它需要的东西：
  // 当前玩家、按名取角色卡、以及复用现有的聊天历史追加（保证实时与回放一致）
  registerVoiceRollHandlers(io, socket, {
    getPlayer: () => gameState.players.get(socket.id),
    getCharacter,
    appendChatHistory,
    deepseek: DEEPSEEK,
    asr: ASR,
    combat
  });

  // 战斗轮（combat:*）。实现在 lib/combat/
  combat.register(socket, { getPlayer: () => gameState.players.get(socket.id) });

  // 骰子卡片的 reaction（所有人，自己的骰子也能点）。每人每条只能留一个表情：
  // 点别的表情 = 换成那个；再点自己已经点的那个 = 取消
  socket.on('dice:react', (data) => {
    const player = gameState.players.get(socket.id);
    if (!player || !data || !DICE_REACTION_EMOJIS.includes(data.emoji)) return;
    const entry = gameState.chatHistory.find(e => e.type === 'dice' && e.id && e.id === data.id);
    if (!entry) return;

    const reactions = entry.reactions || (entry.reactions = {});
    const hadSame = (reactions[data.emoji] || []).includes(player.name);
    // 先把这个人从所有表情里拿掉，保证一人一个
    for (const emoji of Object.keys(reactions)) {
      reactions[emoji] = reactions[emoji].filter(n => n !== player.name);
      if (reactions[emoji].length === 0) delete reactions[emoji];
    }
    if (!hadSame) (reactions[data.emoji] = reactions[data.emoji] || []).push(player.name);

    scheduleChatHistorySave();
    io.emit('dice:reactions', { id: entry.id, reactions });
  });

  // 前情提要（recap:*）。实现在 lib/recap/
  recap.register(socket, { getPlayer: () => gameState.players.get(socket.id) });

  // 骰子投掷 (所有人)
  socket.on('dice:roll', (data) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;

    const historyEntry = {
      type: 'dice',
      id: crypto.randomUUID(),   // reaction 认条目用
      name: player.name,
      role: player.role,
      sides: data.sides,
      result: data.result,
      timestamp: Date.now()
    };
    // regex 掷骰额外字段透传（点击骰子按钮时无此字段）
    if (data.expr) {
      historyEntry.expr = data.expr;
      historyEntry.rolls = data.rolls;
      historyEntry.modifier = data.modifier || 0;
      historyEntry.count = data.count || 1;
    }
    appendChatHistory(historyEntry);

    const broadcast = { id: historyEntry.id, playerName: player.name, role: player.role, sides: data.sides, result: data.result, timestamp: historyEntry.timestamp };
    if (data.expr) {
      broadcast.expr = data.expr;
      broadcast.rolls = data.rolls;
      broadcast.modifier = data.modifier || 0;
      broadcast.count = data.count || 1;
    }
    io.emit('dice:result', broadcast);
  });

  // 聊天消息 (所有人)。payload 为 { message, to }，to 为 null 时是公开消息，
  // 否则是发给该玩家名的私聊（仅发送者与接收者可见）
  socket.on('chat:message', (data) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;

    // 兼容旧客户端的纯字符串格式（视为公开消息）
    const message = typeof data === 'string' ? data : data?.message;
    const to = typeof data === 'string' ? null : (data?.to || null);
    if (typeof message !== 'string' || !message.trim()) return;

    const payload = {
      name: player.name,
      role: player.role,
      message,
      timestamp: Date.now()
    };

    // 公开消息：原样广播
    if (!to) {
      appendChatHistory({ type: 'chat', ...payload });
      io.emit('chat:message', payload);
      return;
    }

    // 私聊：不能私聊自己，且目标必须在线
    if (to === player.name) {
      socket.emit('chat:error', '不能私聊自己');
      return;
    }
    const targetIds = findSocketIdsByName(to);
    if (targetIds.length === 0) {
      socket.emit('chat:error', `私聊失败：${to} 不在线`);
      return;
    }

    const target = gameState.players.get(targetIds[0]);
    const privatePayload = { ...payload, to, toRole: target.role };
    appendChatHistory({ type: 'chat', ...privatePayload });

    // 仅发送者与接收者可见
    socket.emit('chat:message', privatePayload);
    let delivered = false;
    targetIds.forEach(socketId => {
      if (socketId === socket.id) return;
      const t = gameState.players.get(socketId);
      if (t && t.online !== false) {
        io.to(socketId).emit('chat:message', privatePayload);
        delivered = true;
      }
    });
    // 对方在宽限期内掉线：消息已落盘，重连时经历史回放送达
    if (!delivered) {
      socket.emit('chat:notice', `${to} 当前掉线，消息会在其重新连接后送达`);
    }
  });

  // 笔记更新 (所有人可编辑)
  socket.on('notes:update', (content) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;

    gameState.notes = content;
    store.writeText(FILES.notes, content);
    socket.broadcast.emit('notes:sync', content);
  });

  // 人物记录更新 (所有人可编辑)
  socket.on('characterNotes:update', (data) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;
    gameState.characterNotes = data;
    store.writeJson(FILES.characterNotes, data, { pretty: true });
    socket.broadcast.emit('characterNotes:sync', data);
  });

  // 角色卡列表 (所有人)
  socket.on('character:list', () => {
    const names = getCharacterNames();
    socket.emit('character:listResult', { names });
  });

  // 加载角色卡 (所有人)
  socket.on('character:load', (data) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;

    const character = getCharacter(data.name);
    if (character) {
      socket.emit('character:loaded', character);
    } else {
      // 使用 notFound 事件，区分于其他错误
      socket.emit('character:notFound', { name: data.name });
    }
  });

  // 保存角色卡 (所有人)
  // 只改血量，不动角色卡其它字段
  // （血条 UI 在角色卡没载入 DOM 时也能用，走整卡保存会把其它字段冲掉）
  socket.on('character:setHp', ({ name, cur, max }) => {
    const player = gameState.players.get(socket.id);
    if (!player || typeof name !== 'string') return;
    // 玩家只能改自己的角色卡，DM 可以改任何人的
    if (player.role !== 'DM' && name !== player.name) return;

    const characters = loadCharacters();
    const character = characters[name];
    if (!character) { socket.emit('character:error', { message: `没有找到角色卡：${name}` }); return; }

    if (!character.hp) character.hp = { cur: 0, max: 0 };
    if (Number.isFinite(max)) character.hp.max = Math.max(0, Math.round(max));
    if (Number.isFinite(cur)) character.hp.cur = Math.round(cur);
    // 当前血量夹在 0 与上限之间
    character.hp.cur = Math.max(0, Math.min(character.hp.cur, character.hp.max));

    const result = saveCharacter(character);
    if (!result.success) {
      socket.emit('character:error', { message: '保存失败: ' + result.error });
      return;
    }
    io.emit('character:hpUpdated', { name, hp: character.hp });
  });

  // 角色卡 AI 总结：命中指纹就直接返回缓存，不调 API
  socket.on('character:summarize', async ({ name, force }) => {
    const player = gameState.players.get(socket.id);
    if (!player || typeof name !== 'string') return;

    const characters = loadCharacters();
    const character = characters[name];
    if (!character) {
      socket.emit('character:summary', { name, error: `没有找到角色卡：${name}` });
      return;
    }

    const fingerprint = characterFingerprint(character);
    const cached = character.aiSummary;
    if (!force && cached && cached.fingerprint === fingerprint && cached.text) {
      socket.emit('character:summary', { name, summary: cached.text, cached: true });
      return;
    }

    socket.emit('character:summaryPending', { name });
    try {
      const text = await generateCharacterSummary(character, DEEPSEEK);
      character.aiSummary = { text, fingerprint, at: Date.now() };
      saveCharacter(character);
      console.log(`为角色卡「${name}」生成了 AI 总结`);
      socket.emit('character:summary', { name, summary: text, cached: false });
    } catch (err) {
      console.error('生成角色卡总结失败:', err.message);
      socket.emit('character:summary', {
        name,
        error: err.code === 'NO_KEY' ? '服务端未配置 DEEPSEEK_API_KEY' : 'AI 总结生成失败，请稍后重试'
      });
    }
  });

  socket.on('character:save', (data) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;

    if (!data.name || !data.name.trim()) {
      socket.emit('character:error', { message: '角色名不能为空' });
      return;
    }

    const result = saveCharacter(data);
    if (result.success) {
      socket.emit('character:saved', { name: data.name, isNew: result.isNew });
      console.log(`${player.name} 保存了角色卡: ${data.name}`);
      // 广播 HP 更新给所有客户端（用于更新侧边栏 HP 显示）
      io.emit('character:hpUpdated', { name: data.name, hp: data.hp });
    } else {
      socket.emit('character:error', { message: '保存失败: ' + result.error });
    }
  });

  // 删除角色卡（仅 DM）。二次确认在前端，这里只认 DM 身份
  socket.on('character:delete', ({ name }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    if (typeof name !== 'string' || !name.trim()) return;

    // 规则保护：主要角色的卡谁都删不掉。前端也会把这几张的 ✕ 换成锁，
    // 但真正说了算的是这里——客户端是可以被绕过的
    if (PROTECTED_CHARACTERS.includes(name)) {
      socket.emit('character:error', { message: `「${name}」是主要角色，已设为不可删除` });
      return;
    }

    const result = deleteCharacter(name);
    if (!result.success) {
      socket.emit('character:error', { message: '删除失败: ' + result.error });
      return;
    }
    console.log(`DM "${player.name}" 删除了角色卡: ${name}`);

    // 广播给所有人：名单要刷新；卡主自己的血条、正在查看这张卡的面板也得跟着清掉
    io.emit('character:deleted', { name, names: getCharacterNames() });
  });

  // 上传地图资产 (仅 DM)
  socket.on('mapAsset:upload', ({ assetId, base64, originalWidth, originalHeight }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    gameState.mapAssets[assetId] = { base64, originalWidth, originalHeight };
    store.writeJson(FILES.mapAssets, gameState.mapAssets);
    socket.emit('mapAsset:uploaded', { assetId });
  });

  // 按需获取地图资产 (所有人)
  socket.on('mapAsset:fetch', (assetId) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;
    const asset = gameState.mapAssets[assetId];
    if (!asset) { socket.emit('mapAsset:notFound', { assetId }); return; }
    socket.emit('mapAsset:fetched', { assetId, ...asset });
  });

  // 删除地图资产（仅 DM）：移除资产 + 删除所有对应放置实例，不纳入 undo 栈
  socket.on('mapAsset:remove', (assetId) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    if (!gameState.mapAssets[assetId]) return;
    delete gameState.mapAssets[assetId];
    gameState.world.placedMaps = gameState.world.placedMaps.filter(m => m.assetId !== assetId);
    store.writeJson(FILES.mapAssets, gameState.mapAssets);
    scheduleWorldSave();
    io.emit('mapAsset:removed', { assetId });
  });

  // 放置地图 (仅 DM)
  socket.on('placedMap:add', ({ id, assetId, gridX, gridY, gridWidth, isLocked, isBound }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    if (!gameState.mapAssets[assetId]) return;
    pushWorldUndo();
    const mapEntry = { id, assetId, gridX, gridY, gridWidth, isLocked: !!isLocked, isBound: isBound !== false };
    gameState.world.placedMaps.push(mapEntry);
    io.emit('placedMap:added', mapEntry);
    scheduleWorldSave();
  });

  // 移动地图 (仅 DM)，可选附带联动迷雾和四类对象坐标
  socket.on('placedMap:move', ({ id, gridX, gridY, movedFogRects, movedTokens, movedNpcs, movedFreeDrawings, movedRects }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    const map = gameState.world.placedMaps.find(m => m.id === id);
    if (!map) return;
    pushWorldUndo();
    map.gridX = gridX;
    map.gridY = gridY;
    if (Array.isArray(movedFogRects)) {
      movedFogRects.forEach(({ id: fid, x, y }) => {
        const fog = gameState.world.fogRects.find(f => f.id === fid);
        if (fog) { fog.x = x; fog.y = y; }
      });
    }
    if (Array.isArray(movedTokens)) {
      movedTokens.forEach(({ id: tid, gridX: gx, gridY: gy }) => {
        const t = gameState.world.tokens.find(t => t.id === tid);
        if (t) { t.gridX = gx; t.gridY = gy; }
      });
    }
    if (Array.isArray(movedNpcs)) {
      movedNpcs.forEach(({ id: nid, gridX: gx, gridY: gy }) => {
        const n = gameState.world.npcs.find(n => n.id === nid);
        if (n) { n.gridX = gx; n.gridY = gy; }
      });
    }
    if (Array.isArray(movedFreeDrawings)) {
      movedFreeDrawings.forEach(({ id: did, points }) => {
        const d = gameState.world.freeDrawings.find(d => d.id === did);
        if (d && Array.isArray(points)) d.points = points;
      });
    }
    if (Array.isArray(movedRects)) {
      movedRects.forEach(({ id: rid, gridX: gx, gridY: gy }) => {
        const r = gameState.world.rects.find(r => r.id === rid);
        if (r) { r.gridX = gx; r.gridY = gy; }
      });
    }
    io.emit('placedMap:moved', {
      id, gridX, gridY,
      movedFogRects: movedFogRects || [],
      movedTokens: movedTokens || [],
      movedNpcs: movedNpcs || [],
      movedFreeDrawings: movedFreeDrawings || [],
      movedRects: movedRects || [],
    });
    scheduleWorldSave();
  });

  // 缩放地图 (仅 DM)，可选附带联动迷雾和四类对象新坐标/尺寸
  socket.on('placedMap:resize', ({ id, gridWidth, scaledFogRects, scaledTokens, scaledNpcs, scaledFreeDrawings, scaledRects }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    const map = gameState.world.placedMaps.find(m => m.id === id);
    if (!map) return;
    pushWorldUndo();
    map.gridWidth = gridWidth;
    if (Array.isArray(scaledFogRects)) {
      scaledFogRects.forEach(({ id: fid, x, y, w, h }) => {
        const fog = gameState.world.fogRects.find(f => f.id === fid);
        if (fog) { fog.x = x; fog.y = y; fog.w = w; fog.h = h; }
      });
    }
    if (Array.isArray(scaledTokens)) {
      scaledTokens.forEach(({ id: tid, gridX: gx, gridY: gy }) => {
        const t = gameState.world.tokens.find(t => t.id === tid);
        if (t) { t.gridX = gx; t.gridY = gy; }
      });
    }
    if (Array.isArray(scaledNpcs)) {
      scaledNpcs.forEach(({ id: nid, gridX: gx, gridY: gy }) => {
        const n = gameState.world.npcs.find(n => n.id === nid);
        if (n) { n.gridX = gx; n.gridY = gy; }
      });
    }
    if (Array.isArray(scaledFreeDrawings)) {
      scaledFreeDrawings.forEach(({ id: did, points }) => {
        const d = gameState.world.freeDrawings.find(d => d.id === did);
        if (d && Array.isArray(points)) d.points = points;
      });
    }
    if (Array.isArray(scaledRects)) {
      scaledRects.forEach(({ id: rid, gridX: gx, gridY: gy, gridW, gridH }) => {
        const r = gameState.world.rects.find(r => r.id === rid);
        if (r) { r.gridX = gx; r.gridY = gy; r.gridW = gridW; r.gridH = gridH; }
      });
    }
    io.emit('placedMap:resized', {
      id, gridWidth,
      scaledFogRects: scaledFogRects || [],
      scaledTokens: scaledTokens || [],
      scaledNpcs: scaledNpcs || [],
      scaledFreeDrawings: scaledFreeDrawings || [],
      scaledRects: scaledRects || [],
    });
    scheduleWorldSave();
  });

  // 切换地图内对象绑定联动 (仅 DM)，不纳入 undo 栈
  socket.on('placedMap:setBound', ({ id, isBound }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    const map = gameState.world.placedMaps.find(m => m.id === id);
    if (!map) return;
    map.isBound = !!isBound;
    io.emit('placedMap:boundSet', { id, isBound: !!isBound });
    scheduleWorldSave();
  });

  // 锁定/解锁地图 (仅 DM)
  socket.on('placedMap:setLock', ({ id, isLocked }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    const map = gameState.world.placedMaps.find(m => m.id === id);
    if (!map) return;
    pushWorldUndo();
    map.isLocked = isLocked;
    io.emit('placedMap:lockSet', { id, isLocked });
    scheduleWorldSave();
  });

  // 删除地图 (仅 DM)
  socket.on('placedMap:remove', (id) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    const idx = gameState.world.placedMaps.findIndex(m => m.id === id);
    if (idx === -1) return;
    pushWorldUndo();
    gameState.world.placedMaps.splice(idx, 1);
    io.emit('placedMap:removed', id);
    scheduleWorldSave();
  });

  // 实时笔画广播（不存档，仅转发给其他人用于实时预览）
  socket.on('draw:liveStroke', ({ id, points, color, strokeWidth }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    socket.broadcast.emit('draw:liveStroke', { id, points, color, strokeWidth });
  });

  // 添加自由笔画 (仅 DM，乐观渲染：只广播给其他人)
  socket.on('draw:freeStroke', ({ id, points, color, strokeWidth }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    pushWorldUndo();
    gameState.world.freeDrawings.push({ id, points, color, strokeWidth });
    socket.broadcast.emit('draw:freeStroke', { id, points, color, strokeWidth });
    scheduleWorldSave();
  });

  // 添加矩形 (仅 DM，乐观渲染：只广播给其他人)
  socket.on('draw:rect', ({ id, gridX, gridY, gridW, gridH, color, strokeWidth }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    pushWorldUndo();
    gameState.world.rects.push({ id, gridX, gridY, gridW, gridH, color, strokeWidth });
    socket.broadcast.emit('draw:rect', { id, gridX, gridY, gridW, gridH, color, strokeWidth });
    scheduleWorldSave();
  });

  // 删除单个绘图对象 (仅 DM)
  socket.on('draw:remove', (id) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    pushWorldUndo();
    const di = gameState.world.freeDrawings.findIndex(d => d.id === id);
    if (di !== -1) gameState.world.freeDrawings.splice(di, 1);
    const ri = gameState.world.rects.findIndex(r => r.id === id);
    if (ri !== -1) gameState.world.rects.splice(ri, 1);
    io.emit('draw:remove', id);
    scheduleWorldSave();
  });

  // 清空世界所有笔画和矩形 (仅 DM)
  socket.on('draw:clearAll', () => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    pushWorldUndo();
    gameState.world.freeDrawings = [];
    gameState.world.rects = [];
    io.emit('draw:clearAll');
    scheduleWorldSave();
  });

  // 添加迷雾遮罩 (仅 DM)
  socket.on('fog:add', ({ x, y, w, h }) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    if (!(w > 0 && h > 0)) return;
    pushWorldUndo();
    const id = `fog_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const fogRect = { id, x, y, w, h };
    gameState.world.fogRects.push(fogRect);
    io.emit('fog:added', fogRect);
    scheduleWorldSave();
  });

  // 删除迷雾遮罩 (仅 DM)
  socket.on('fog:remove', (id) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    const idx = gameState.world.fogRects.findIndex(f => f.id === id);
    if (idx === -1) return;
    pushWorldUndo();
    gameState.world.fogRects.splice(idx, 1);
    io.emit('fog:removed', { id });
    scheduleWorldSave();
  });

  // 撤销世界操作 (仅 DM)
  socket.on('history:undo', () => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    if (undoStack.length === 0) return;
    redoStack.push(JSON.parse(JSON.stringify(gameState.world)));
    if (redoStack.length > MAX_UNDO_STACK) redoStack.shift();
    gameState.world = undoStack.pop();
    scheduleWorldSave();
    io.emit('world:sync', gameState.world);
  });

  // 重做世界操作 (仅 DM)
  socket.on('history:redo', () => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    if (redoStack.length === 0) return;
    undoStack.push(JSON.parse(JSON.stringify(gameState.world)));
    if (undoStack.length > MAX_UNDO_STACK) undoStack.shift();
    gameState.world = redoStack.pop();
    scheduleWorldSave();
    io.emit('world:sync', gameState.world);
  });

  // 保存 DM UI 偏好（画笔/矩形颜色，仅 DM）
  // 浮动窗口位置 / 固定状态（所有人都可存，按自己的名字分桶）
  // 位置以「贴哪条边 + 到该边的距离」存储（ax/ox、ay/oy），不是绝对坐标——
  // 浏览器缩放会改变视口的 CSS 像素尺寸，绝对坐标在新比例下会落到界外。
  // 旧的 x/y 仍然读写，客户端首次解析时就地升级成锚点
  socket.on('layout:save', ({ panelId, x, y, w, h, ax, ox, ay, oy, pinned }) => {
    const player = gameState.players.get(socket.id);
    if (!player || typeof panelId !== 'string') return;

    if (!gameState.uiPrefs.layouts) gameState.uiPrefs.layouts = {};
    const bucket = gameState.uiPrefs.layouts[player.name] || (gameState.uiPrefs.layouts[player.name] = {});
    const entry = bucket[panelId] || (bucket[panelId] = {});

    if (Number.isFinite(x)) entry.x = Math.round(x);
    if (Number.isFinite(y)) entry.y = Math.round(y);
    if (ax === 'left' || ax === 'right')  entry.ax = ax;
    if (ay === 'top'  || ay === 'bottom') entry.ay = ay;
    if (Number.isFinite(ox)) entry.ox = Math.round(ox);
    if (Number.isFinite(oy)) entry.oy = Math.round(oy);
    // 用户拖边框改过的窗口尺寸。上下限由前端把关，这里只挡明显不合理的值
    if (Number.isFinite(w) && w > 0 && w <= 4000) entry.w = Math.round(w);
    if (Number.isFinite(h) && h > 0 && h <= 4000) entry.h = Math.round(h);
    if (typeof pinned === 'boolean') entry.pinned = pinned;

    scheduleUiPrefsSave();
  });

  socket.on('uiPrefs:save', (prefs) => {
    const player = gameState.players.get(socket.id);
    if (player?.role !== 'DM') return;
    if (typeof prefs.penColor === 'string') gameState.uiPrefs.penColor = prefs.penColor;
    if (typeof prefs.rectColor === 'string') gameState.uiPrefs.rectColor = prefs.rectColor;
    scheduleUiPrefsSave();
  });

  // 主动退出：不走宽限期，立刻清理（与「被浏览器挂起」是两回事）
  socket.on('player:leave', () => {
    finalizePlayerLeave(socket.id, '主动退出游戏');
  });

  // 断开连接：先进入宽限期，不立刻判定离开
  // （Safari 等浏览器会挂起后台标签页的 JS，心跳中断并不代表人走了）
  socket.on('disconnect', (reason) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;

    console.log(`${player.role} "${player.name}" 连接断开 (${reason})，` +
                `进入 ${DISCONNECT_GRACE_MS / 1000}s 宽限期`);

    player.online = false;
    player.disconnectedAt = Date.now();

    // 名单标灰，但仍可被 @ ；棋子和颜色都保留
    io.emit('roster:sync', buildRoster());

    leaveTimers.set(socket.id, setTimeout(() => {
      finalizePlayerLeave(socket.id, '宽限期结束，离开游戏');
    }, DISCONNECT_GRACE_MS));
  });
});

// Render 每次部署都先发 SIGTERM：退出前把还压在防抖里的写入落盘，否则会丢掉最后 500ms 的改动
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    store.flushPending();
    process.exit(0);
  });
}

// 启动服务器
server.listen(PORT, () => {
  console.log(`服务器运行在 http://localhost:${PORT}`);
});
