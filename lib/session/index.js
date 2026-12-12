/**
 * 谁在房间里：加入（含 DM 密码与「只能有一个 DM」）、选色、掉线宽限期、主动退出、在线名单，
 * 以及按用户名记住的 UI 偏好（DM 画笔 / 矩形颜色 + 每个人的浮动窗口布局）。
 *
 * 负责：players / dm 两份内存状态与 ui_prefs.json（500ms 防抖），以及
 *       join / selectColor / layout:save / uiPrefs:save / player:leave / disconnect。
 *       掉线先进 graceMs 宽限期（浏览器挂起后台标签页会断心跳，不代表人走了），
 *       同名同身份在宽限期内重连会静默接管旧会话；主动退出不走宽限期。
 * 不负责：joinSuccess 里其他模块的状态（由 getJoinState 注入）、删棋子（removePlayerToken）。
 *
 * 谁调用：server.js——createSession(...) 一次，每个连接 register(socket)；
 *         其他模块用 getPlayer(socketId) 认身份，chat 私聊用 findSocketIdsByName。
 */
const store = require('../store');

/**
 * @param {object} opts
 * @param {import('socket.io').Server} opts.io
 * @param {string} opts.file ui_prefs.json 路径
 * @param {number} opts.graceMs 掉线宽限期
 * @param {(name: string) => ({cur: number, max: number}|null)} opts.getCharacterHP 玩家列表附带血量
 * @param {(color: string) => void} opts.removePlayerToken 玩家真正离开时删他的棋子
 * @param {(name: string, role: string) => object} opts.getJoinState joinSuccess 里其他模块的那部分
 */
function createSession({ io, file, graceMs, getCharacterHP, removePlayerToken, getJoinState }) {
  let dm = null;              // 当前 DM { socketId, name }
  const players = new Map();  // socketId -> { name, color, role, online, disconnectedAt? }
  // UI 偏好 { penColor, rectColor, layouts: { 用户名: { 面板id: { ax, ox, ay, oy, w, h, pinned } } } }
  const uiPrefs = store.readJson(file, { penColor: '#cc0000', rectColor: '#cc0000', layouts: {} });

  // 构建当前在线名单（供客户端 @ 私聊建议框和头像使用）
  function buildRoster() {
    return Array.from(players.values()).map(p => ({
      name: p.name,
      role: p.role,
      color: p.color,
      online: p.online !== false
    }));
  }

  // 按玩家名查找 socketId（同名多连接时全部返回）
  function findSocketIdsByName(name) {
    const ids = [];
    players.forEach((p, socketId) => {
      if (p.name === name) ids.push(socketId);
    });
    return ids;
  }

  // socketId -> 宽限期计时器
  const leaveTimers = new Map();

  // 浮动窗口布局按用户名持久化（项目没有账号系统，名字就是身份）
  function scheduleUiPrefsSave() {
    store.scheduleJson(file, () => uiPrefs);
  }

  function getLayoutFor(name) {
    return (uiPrefs.layouts && uiPrefs.layouts[name]) || {};
  }

  // 已被占用的颜色（含宽限期内掉线的玩家，避免颜色被顶掉）
  function getTakenColors() {
    const taken = [];
    players.forEach(p => {
      if (p.color) taken.push(p.color);
    });
    return taken;
  }

  // 宽限期内同名同角色重连：接管旧会话（保留颜色和棋子），返回旧记录
  function takeOverPreviousSession(socketId, name, role) {
    for (const [oldId, p] of players) {
      if (oldId === socketId) continue;
      if (p.online === false && p.name === name && p.role === role) {
        clearTimeout(leaveTimers.get(oldId));
        leaveTimers.delete(oldId);
        players.delete(oldId);
        return p;
      }
    }
    return null;
  }

  // 真正把玩家移出房间：宽限期到期，或玩家主动退出
  function finalizePlayerLeave(socketId, reason) {
    const player = players.get(socketId);
    if (!player) return;

    clearTimeout(leaveTimers.get(socketId));
    leaveTimers.delete(socketId);
    console.log(`${player.role} "${player.name}" ${reason}`);

    if (dm?.socketId === socketId) {
      dm = null;
      io.emit('dmLeft');
    }

    // 删除该玩家的棋子并广播
    const leftColor = player.color;
    if (leftColor) removePlayerToken(leftColor);

    players.delete(socketId);

    io.emit('playerLeft', { name: player.name, role: player.role, color: leftColor });
    io.emit('takenColors', getTakenColors());
    io.emit('roster:sync', buildRoster());
  }

  function register(socket) {
    // 用户加入游戏
    socket.on('join', ({ name, role, password }) => {
      // DM 密码验证
      if (role === 'DM') {
        if (password !== '12138') {
          socket.emit('joinError', '管理员密码错误');
          return;
        }
        // 检查是否已有 DM（宽限期内掉线的 DM 允许自己重连回来）
        const dmSocketId = dm?.socketId;
        const existingDm = dmSocketId ? players.get(dmSocketId) : null;
        if (existingDm && dmSocketId !== socket.id && existingDm.name !== name) {
          socket.emit('joinError', '已有 DM 在房间中');
          return;
        }
        dm = { socketId: socket.id, name };
      }

      // 宽限期内重连则接管旧会话，保留颜色（棋子本就没被删）
      const previous = takeOverPreviousSession(socket.id, name, role);

      // 保存玩家信息
      players.set(socket.id, {
        name,
        role,
        color: previous ? previous.color : null,
        online: true
      });

      // 获取已被占用的颜色
      const takenColors = [];
      players.forEach(p => {
        if (p.color) takenColors.push(p.color);
      });

      // 获取玩家列表时附带角色卡 HP
      const playersWithHP = Array.from(players.values()).map(p => ({
        ...p,
        characterHP: p.color ? getCharacterHP(p.name) : null
      }));

      // 发送加入成功和当前游戏状态（其余模块的那部分由 getJoinState 拼好）
      const extra = getJoinState(name, role);
      socket.emit('joinSuccess', {
        role,
        name,
        dmName: dm?.name || null,
        takenColors,
        // 服务端没配 ASR key 时前端直接禁用麦克风按钮
        voiceRollEnabled: extra.voiceRollEnabled,
        // 不可删除的角色卡，前端据此把 ✕ 换成锁
        protectedCharacters: extra.protectedCharacters,
        uiPrefs: role === 'DM' ? uiPrefs : undefined,
        layout: getLayoutFor(name),
        combat: extra.combat,
        gameState: {
          players: playersWithHP,
          notes: extra.notes,
          characterNotes: extra.characterNotes,
          // AC 未公开时，玩家那份历史里的命中投抹掉 AC 数值
          chatHistory: extra.chatHistory,
          world: extra.world
        }
      });

      // 广播给其他人（宽限期内的重连是静默的，不刷系统消息）
      if (!previous) {
        socket.broadcast.emit('playerJoined', {
          name,
          role,
          dmName: dm?.name || null
        });
      }

      // 广播最新在线名单（供 @ 私聊建议框使用）
      io.emit('roster:sync', buildRoster());

      console.log(`${role} "${name}" 加入游戏`);
    });

    // 玩家选择颜色
    socket.on('selectColor', (color) => {
      const player = players.get(socket.id);
      if (!player) return;

      // 检查颜色是否被「别人」占用（自己重连补发同一颜色时应放行）
      const takenByOthers = [];
      players.forEach((p, socketId) => {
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

    // 保存 DM UI 偏好（画笔/矩形颜色，仅 DM）
    // 浮动窗口位置 / 固定状态（所有人都可存，按自己的名字分桶）
    // 位置以「贴哪条边 + 到该边的距离」存储（ax/ox、ay/oy），不是绝对坐标——
    // 浏览器缩放会改变视口的 CSS 像素尺寸，绝对坐标在新比例下会落到界外。
    // 旧的 x/y 仍然读写，客户端首次解析时就地升级成锚点
    socket.on('layout:save', ({ panelId, x, y, w, h, ax, ox, ay, oy, pinned }) => {
      const player = players.get(socket.id);
      if (!player || typeof panelId !== 'string') return;

      if (!uiPrefs.layouts) uiPrefs.layouts = {};
      const bucket = uiPrefs.layouts[player.name] || (uiPrefs.layouts[player.name] = {});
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
      const player = players.get(socket.id);
      if (player?.role !== 'DM') return;
      if (typeof prefs.penColor === 'string') uiPrefs.penColor = prefs.penColor;
      if (typeof prefs.rectColor === 'string') uiPrefs.rectColor = prefs.rectColor;
      scheduleUiPrefsSave();
    });

    // 主动退出：不走宽限期，立刻清理（与「被浏览器挂起」是两回事）
    socket.on('player:leave', () => {
      finalizePlayerLeave(socket.id, '主动退出游戏');
    });

    // 断开连接：先进入宽限期，不立刻判定离开
    // （Safari 等浏览器会挂起后台标签页的 JS，心跳中断并不代表人走了）
    socket.on('disconnect', (reason) => {
      const player = players.get(socket.id);
      if (!player) return;

      console.log(`${player.role} "${player.name}" 连接断开 (${reason})，` +
                  `进入 ${graceMs / 1000}s 宽限期`);

      player.online = false;
      player.disconnectedAt = Date.now();

      // 名单标灰，但仍可被 @ ；棋子和颜色都保留
      io.emit('roster:sync', buildRoster());

      leaveTimers.set(socket.id, setTimeout(() => {
        finalizePlayerLeave(socket.id, '宽限期结束，离开游戏');
      }, graceMs));
    });
  }

  return { register, getPlayer: socketId => players.get(socketId), findSocketIdsByName };
}

module.exports = { createSession };
