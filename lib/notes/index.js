/**
 * 共享笔记（左栏 textarea）与登场人物表（右栏），所有人可编辑。
 *
 * 负责：notes.txt / characters_notes.json（收到就立即写盘；防抖在客户端）、notes:update / characterNotes:update。
 * ⚠️ 这对事件的收发两端是承重墙：前端曾在一次重构里被删掉接线，三名玩家一整天的笔记全部丢失
 *    （见 CLAUDE.md）。改这里之后跑 npm test——冒烟测试会走一遍「写 → 落盘 → 对方收到 → 刷新还在」。
 *
 * 谁调用：server.js——createNotes(...) 一次，每个连接 register(socket, { getPlayer })；joinSuccess 取 get()。
 */
const store = require('../store');

/**
 * @param {object} opts
 * @param {import('socket.io').Server} opts.io
 * @param {{notes: string, characterNotes: string}} opts.files
 */
function createNotes({ io, files }) {
  let notes = store.readText(files.notes, '');                 // 共享笔记（纯文本）
  let characterNotes = store.readJson(files.characterNotes, []); // 登场人物 [{ name, info }]

  function register(socket, { getPlayer }) {
    // 笔记更新 (所有人可编辑)
    socket.on('notes:update', (content) => {
      const player = getPlayer();
      if (!player) return;

      notes = content;
      store.writeText(files.notes, content);
      socket.broadcast.emit('notes:sync', content);
    });

    // 人物记录更新 (所有人可编辑)
    socket.on('characterNotes:update', (data) => {
      const player = getPlayer();
      if (!player) return;
      characterNotes = data;
      store.writeJson(files.characterNotes, data, { pretty: true });
      socket.broadcast.emit('characterNotes:sync', data);
    });
  }

  return { register, get: () => ({ notes, characterNotes }) };
}

module.exports = { createNotes };
