/**
 * 地图世界：放置地图、地图资产、棋子 / NPC、画笔 / 矩形、迷雾、撤销重做。
 *
 * 负责：world（world.json，500ms 防抖）与 mapAssets（map_assets.json，立即写）两份状态、
 *       这些对象的全部 socket 事件、服务端撤销 / 重做栈（20 步，只在内存里，重启清空）。
 *       所有改动都走「DM guard → 改状态 → io.emit → 落盘」。
 * 不负责：玩家身份（register 时注入 getPlayer）。
 *
 * 谁调用：server.js——createWorld(...) 一次，每个连接 register(socket, { getPlayer })；
 *         joinSuccess 取 get()；玩家真正离开时 session 调 removeToken(color)。
 */
const store = require('../store');

/** 撤销/重做栈最大长度 */
const MAX_UNDO_STACK = 20;

// 读取世界状态，并给老存档补上缺的字段
function loadWorld(file) {
  const data = store.readJson(file, null);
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

/**
 * @param {object} opts
 * @param {import('socket.io').Server} opts.io
 * @param {{world: string, mapAssets: string}} opts.files 数据文件路径（lib/config.js 的 FILES）
 */
function createWorld({ io, files }) {
  let world = loadWorld(files.world);                // { placedMaps, tokens, npcs, freeDrawings, rects, fogRects }
  const mapAssets = store.readJson(files.mapAssets, {}); // { assetId: { base64, originalWidth, originalHeight } }

  // 延迟保存世界状态（500ms 防抖）
  function scheduleWorldSave() {
    store.scheduleJson(files.world, () => world);
  }

  // 撤销/重做栈（仅 DM，内存，重启后清空）
  let undoStack = [];
  let redoStack = [];

  // 在 world mutation 前调用：保存快照 + 清空 redoStack
  function pushWorldUndo() {
    undoStack.push(JSON.parse(JSON.stringify(world)));
    if (undoStack.length > MAX_UNDO_STACK) undoStack.shift();
    redoStack = [];
  }


  /** 玩家真正离开房间（宽限期到期 / 主动退出）时删掉他的棋子 */
  function removeToken(color) {
    const tokenIdx = world.tokens.findIndex(t => t.color === color);
    if (tokenIdx === -1) return;
    world.tokens.splice(tokenIdx, 1);
    scheduleWorldSave();
    io.emit('token:remove', color);
  }

  function register(socket, { getPlayer }) {
    // 棋子生成 (DM 可生成所有，玩家只能生成自己的)
    socket.on('token:spawn', ({ color, gridX, gridY }) => {
      const player = getPlayer();
      if (!player) return;
      if (player.role === 'Player' && player.color !== color) return;

      pushWorldUndo();
      // 同颜色只保留一个棋子
      const idx = world.tokens.findIndex(t => t.color === color);
      if (idx !== -1) world.tokens.splice(idx, 1);
      world.tokens.push({ id: color, color, gridX, gridY });
      io.emit('token:spawn', { color, gridX, gridY });
      scheduleWorldSave();
    });

    // 棋子移动 (DM 可移动所有，玩家只能移动自己的)
    socket.on('token:move', ({ color, gridX, gridY }) => {
      const player = getPlayer();
      if (!player) return;
      if (player.role === 'Player' && player.color !== color) return;

      pushWorldUndo();
      const token = world.tokens.find(t => t.color === color);
      if (token) { token.gridX = gridX; token.gridY = gridY; }
      io.emit('token:move', { color, gridX, gridY });
      scheduleWorldSave();
    });

    // 清除所有棋子 (仅 DM)
    socket.on('token:clearAll', () => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;

      pushWorldUndo();
      world.tokens = [];
      io.emit('token:clearAll');
      scheduleWorldSave();
    });

    // NPC 生成 (仅 DM)
    socket.on('npc:spawn', ({ id, gridX, gridY, color }) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;

      pushWorldUndo();
      const npcColor = color || '#7f8c8d';
      world.npcs.push({ id, gridX, gridY, color: npcColor });
      io.emit('npc:spawn', { id, gridX, gridY, color: npcColor });
      scheduleWorldSave();
    });

    // NPC 移动 (仅 DM)
    socket.on('npc:move', ({ id, gridX, gridY }) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;

      pushWorldUndo();
      const npc = world.npcs.find(n => n.id === id);
      if (npc) { npc.gridX = gridX; npc.gridY = gridY; }
      io.emit('npc:move', { id, gridX, gridY });
      scheduleWorldSave();
    });

    // NPC 删除 (仅 DM)
    socket.on('npc:remove', (id) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;

      pushWorldUndo();
      const idx = world.npcs.findIndex(n => n.id === id);
      if (idx !== -1) world.npcs.splice(idx, 1);
      io.emit('npc:remove', id);
      scheduleWorldSave();
    });

    // 清除所有 NPC (仅 DM)
    socket.on('npc:clearAll', () => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;

      pushWorldUndo();
      world.npcs = [];
      io.emit('npc:clearAll');
      scheduleWorldSave();
    });

    // 上传地图资产 (仅 DM)
    socket.on('mapAsset:upload', ({ assetId, base64, originalWidth, originalHeight }) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      mapAssets[assetId] = { base64, originalWidth, originalHeight };
      store.writeJson(files.mapAssets, mapAssets);
      socket.emit('mapAsset:uploaded', { assetId });
    });

    // 按需获取地图资产 (所有人)
    socket.on('mapAsset:fetch', (assetId) => {
      const player = getPlayer();
      if (!player) return;
      const asset = mapAssets[assetId];
      if (!asset) { socket.emit('mapAsset:notFound', { assetId }); return; }
      socket.emit('mapAsset:fetched', { assetId, ...asset });
    });

    // 删除地图资产（仅 DM）：移除资产 + 删除所有对应放置实例，不纳入 undo 栈
    socket.on('mapAsset:remove', (assetId) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      if (!mapAssets[assetId]) return;
      delete mapAssets[assetId];
      world.placedMaps = world.placedMaps.filter(m => m.assetId !== assetId);
      store.writeJson(files.mapAssets, mapAssets);
      scheduleWorldSave();
      io.emit('mapAsset:removed', { assetId });
    });

    // 放置地图 (仅 DM)
    socket.on('placedMap:add', ({ id, assetId, gridX, gridY, gridWidth, isLocked, isBound }) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      if (!mapAssets[assetId]) return;
      pushWorldUndo();
      const mapEntry = { id, assetId, gridX, gridY, gridWidth, isLocked: !!isLocked, isBound: isBound !== false };
      world.placedMaps.push(mapEntry);
      io.emit('placedMap:added', mapEntry);
      scheduleWorldSave();
    });

    // 移动地图 (仅 DM)，可选附带联动迷雾和四类对象坐标
    socket.on('placedMap:move', ({ id, gridX, gridY, movedFogRects, movedTokens, movedNpcs, movedFreeDrawings, movedRects }) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      const map = world.placedMaps.find(m => m.id === id);
      if (!map) return;
      pushWorldUndo();
      map.gridX = gridX;
      map.gridY = gridY;
      if (Array.isArray(movedFogRects)) {
        movedFogRects.forEach(({ id: fid, x, y }) => {
          const fog = world.fogRects.find(f => f.id === fid);
          if (fog) { fog.x = x; fog.y = y; }
        });
      }
      if (Array.isArray(movedTokens)) {
        movedTokens.forEach(({ id: tid, gridX: gx, gridY: gy }) => {
          const t = world.tokens.find(t => t.id === tid);
          if (t) { t.gridX = gx; t.gridY = gy; }
        });
      }
      if (Array.isArray(movedNpcs)) {
        movedNpcs.forEach(({ id: nid, gridX: gx, gridY: gy }) => {
          const n = world.npcs.find(n => n.id === nid);
          if (n) { n.gridX = gx; n.gridY = gy; }
        });
      }
      if (Array.isArray(movedFreeDrawings)) {
        movedFreeDrawings.forEach(({ id: did, points }) => {
          const d = world.freeDrawings.find(d => d.id === did);
          if (d && Array.isArray(points)) d.points = points;
        });
      }
      if (Array.isArray(movedRects)) {
        movedRects.forEach(({ id: rid, gridX: gx, gridY: gy }) => {
          const r = world.rects.find(r => r.id === rid);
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
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      const map = world.placedMaps.find(m => m.id === id);
      if (!map) return;
      pushWorldUndo();
      map.gridWidth = gridWidth;
      if (Array.isArray(scaledFogRects)) {
        scaledFogRects.forEach(({ id: fid, x, y, w, h }) => {
          const fog = world.fogRects.find(f => f.id === fid);
          if (fog) { fog.x = x; fog.y = y; fog.w = w; fog.h = h; }
        });
      }
      if (Array.isArray(scaledTokens)) {
        scaledTokens.forEach(({ id: tid, gridX: gx, gridY: gy }) => {
          const t = world.tokens.find(t => t.id === tid);
          if (t) { t.gridX = gx; t.gridY = gy; }
        });
      }
      if (Array.isArray(scaledNpcs)) {
        scaledNpcs.forEach(({ id: nid, gridX: gx, gridY: gy }) => {
          const n = world.npcs.find(n => n.id === nid);
          if (n) { n.gridX = gx; n.gridY = gy; }
        });
      }
      if (Array.isArray(scaledFreeDrawings)) {
        scaledFreeDrawings.forEach(({ id: did, points }) => {
          const d = world.freeDrawings.find(d => d.id === did);
          if (d && Array.isArray(points)) d.points = points;
        });
      }
      if (Array.isArray(scaledRects)) {
        scaledRects.forEach(({ id: rid, gridX: gx, gridY: gy, gridW, gridH }) => {
          const r = world.rects.find(r => r.id === rid);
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
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      const map = world.placedMaps.find(m => m.id === id);
      if (!map) return;
      map.isBound = !!isBound;
      io.emit('placedMap:boundSet', { id, isBound: !!isBound });
      scheduleWorldSave();
    });

    // 锁定/解锁地图 (仅 DM)
    socket.on('placedMap:setLock', ({ id, isLocked }) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      const map = world.placedMaps.find(m => m.id === id);
      if (!map) return;
      pushWorldUndo();
      map.isLocked = isLocked;
      io.emit('placedMap:lockSet', { id, isLocked });
      scheduleWorldSave();
    });

    // 删除地图 (仅 DM)
    socket.on('placedMap:remove', (id) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      const idx = world.placedMaps.findIndex(m => m.id === id);
      if (idx === -1) return;
      pushWorldUndo();
      world.placedMaps.splice(idx, 1);
      io.emit('placedMap:removed', id);
      scheduleWorldSave();
    });

    // 实时笔画广播（不存档，仅转发给其他人用于实时预览）
    socket.on('draw:liveStroke', ({ id, points, color, strokeWidth }) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      socket.broadcast.emit('draw:liveStroke', { id, points, color, strokeWidth });
    });

    // 添加自由笔画 (仅 DM，乐观渲染：只广播给其他人)
    socket.on('draw:freeStroke', ({ id, points, color, strokeWidth }) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      pushWorldUndo();
      world.freeDrawings.push({ id, points, color, strokeWidth });
      socket.broadcast.emit('draw:freeStroke', { id, points, color, strokeWidth });
      scheduleWorldSave();
    });

    // 添加矩形 (仅 DM，乐观渲染：只广播给其他人)
    socket.on('draw:rect', ({ id, gridX, gridY, gridW, gridH, color, strokeWidth }) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      pushWorldUndo();
      world.rects.push({ id, gridX, gridY, gridW, gridH, color, strokeWidth });
      socket.broadcast.emit('draw:rect', { id, gridX, gridY, gridW, gridH, color, strokeWidth });
      scheduleWorldSave();
    });

    // 删除单个绘图对象 (仅 DM)
    socket.on('draw:remove', (id) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      pushWorldUndo();
      const di = world.freeDrawings.findIndex(d => d.id === id);
      if (di !== -1) world.freeDrawings.splice(di, 1);
      const ri = world.rects.findIndex(r => r.id === id);
      if (ri !== -1) world.rects.splice(ri, 1);
      io.emit('draw:remove', id);
      scheduleWorldSave();
    });

    // 清空世界所有笔画和矩形 (仅 DM)
    socket.on('draw:clearAll', () => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      pushWorldUndo();
      world.freeDrawings = [];
      world.rects = [];
      io.emit('draw:clearAll');
      scheduleWorldSave();
    });

    // 添加迷雾遮罩 (仅 DM)
    socket.on('fog:add', ({ x, y, w, h }) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      if (!(w > 0 && h > 0)) return;
      pushWorldUndo();
      const id = `fog_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const fogRect = { id, x, y, w, h };
      world.fogRects.push(fogRect);
      io.emit('fog:added', fogRect);
      scheduleWorldSave();
    });

    // 删除迷雾遮罩 (仅 DM)
    socket.on('fog:remove', (id) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      const idx = world.fogRects.findIndex(f => f.id === id);
      if (idx === -1) return;
      pushWorldUndo();
      world.fogRects.splice(idx, 1);
      io.emit('fog:removed', { id });
      scheduleWorldSave();
    });

    // 撤销世界操作 (仅 DM)
    socket.on('history:undo', () => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      if (undoStack.length === 0) return;
      redoStack.push(JSON.parse(JSON.stringify(world)));
      if (redoStack.length > MAX_UNDO_STACK) redoStack.shift();
      world = undoStack.pop();
      scheduleWorldSave();
      io.emit('world:sync', world);
    });

    // 重做世界操作 (仅 DM)
    socket.on('history:redo', () => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      if (redoStack.length === 0) return;
      undoStack.push(JSON.parse(JSON.stringify(world)));
      if (undoStack.length > MAX_UNDO_STACK) undoStack.shift();
      world = redoStack.pop();
      scheduleWorldSave();
      io.emit('world:sync', world);
    });
  }

  return { register, get: () => world, removeToken };
}

module.exports = { createWorld };
