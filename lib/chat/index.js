/**
 * 聊天与骰子卡片：公开 / 私聊消息、手动掷骰、骰子 reaction，以及最近 100 条历史。
 *
 * 负责：chat_history.json（500ms 防抖）、chat:message / dice:roll / dice:react。
 *       私聊只有收发双方看得到（DM 也不是旁观者），joinSuccess 的历史按人过滤（historyFor）。
 * 不负责：语音掷骰（lib/voice-roll 用 append 往历史里写，保证实时与回放一致）。
 *
 * 谁调用：server.js——createChat(...) 一次，每个连接 register(socket, { getPlayer })。
 */
const crypto = require('crypto');
const store = require('../store');
const { DICE_REACTIONS } = require('../../shared/dice-card');

/** 聊天历史最大保留条数（聊天 + 骰子合计，超出从最早的删） */
const MAX_CHAT_HISTORY = 100;
/** 骰子卡片能用的 reaction（和前端共用 shared/dice-card.js 那一份） */
const DICE_REACTION_EMOJIS = DICE_REACTIONS.map(r => r.emoji);

// 判断一条聊天历史对指定用户是否可见（私聊仅收发双方可见）
function isChatEntryVisibleTo(entry, name) {
  if (!entry.to) return true;
  return entry.name === name || entry.to === name;
}

/**
 * @param {object} opts
 * @param {import('socket.io').Server} opts.io
 * @param {string} opts.file chat_history.json 路径
 * @param {{getPlayer: Function, findSocketIdsByName: Function}} opts.session 私聊要按名字找对方的连接
 * @param {(entry: object, role: string) => object} opts.redactEntry 战斗轮：AC 未公开时给玩家的历史抹掉 AC
 */
function createChat({ io, file, session, redactEntry }) {
  const chatHistory = store.readJson(file, []);
  const getPlayerBySocketId = session.getPlayer;
  const findSocketIdsByName = session.findSocketIdsByName;

  // 追加一条聊天/骰子记录到历史（自动截断 + 防抖落盘）
  function appendChatHistory(entry) {
    chatHistory.push(entry);
    if (chatHistory.length > MAX_CHAT_HISTORY) {
      chatHistory.splice(0, chatHistory.length - MAX_CHAT_HISTORY);
    }
    scheduleChatHistorySave();
  }

  // 历史条目原地改动（例如 reaction）之后也走同一个防抖落盘
  function scheduleChatHistorySave() {
    store.scheduleJson(file, () => chatHistory);
  }

  /** 某人加入时看到的历史：私聊只留跟他有关的，AC 未公开时抹掉命中投的 AC */
  function historyFor(name, role) {
    return chatHistory.filter(e => isChatEntryVisibleTo(e, name)).map(e => redactEntry(e, role));
  }

  function register(socket, { getPlayer }) {
    // 骰子卡片的 reaction（所有人，自己的骰子也能点）。每人每条只能留一个表情：
    // 点别的表情 = 换成那个；再点自己已经点的那个 = 取消
    socket.on('dice:react', (data) => {
      const player = getPlayer();
      if (!player || !data || !DICE_REACTION_EMOJIS.includes(data.emoji)) return;
      const entry = chatHistory.find(e => e.type === 'dice' && e.id && e.id === data.id);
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

    // 骰子投掷 (所有人)
    socket.on('dice:roll', (data) => {
      const player = getPlayer();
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
      const player = getPlayer();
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

      const target = getPlayerBySocketId(targetIds[0]);
      const privatePayload = { ...payload, to, toRole: target.role };
      appendChatHistory({ type: 'chat', ...privatePayload });

      // 仅发送者与接收者可见
      socket.emit('chat:message', privatePayload);
      let delivered = false;
      targetIds.forEach(socketId => {
        if (socketId === socket.id) return;
        const t = getPlayerBySocketId(socketId);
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
  }

  return { register, append: appendChatHistory, historyFor };
}

module.exports = { createChat };
