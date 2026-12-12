/*
 * 服务端广播的世界变化：棋子 / NPC / 笔画 / 迷雾 / 地图 / 地图资产，以及撤销重做后的整份 world:sync。
 */

// ===== 服务端同步：棋子 / NPC =====
socket.on('token:spawn', ({ color, gridX, gridY }) => {
    const idx = worldTokensData.findIndex(t => t.color === color);
    if (idx !== -1) {
        worldTokensData.splice(idx, 1);
        const old = worldTokenNodes.get(color);
        if (old) { old.destroy(); worldTokenNodes.delete(color); }
    }
    const tokenData = { color, gridX, gridY };
    worldTokensData.push(tokenData);
    if (dynamicLayer) renderWorldToken(tokenData);
});

socket.on('token:move', ({ color, gridX, gridY }) => {
    const t = worldTokensData.find(t => t.color === color);
    if (t) { t.gridX = gridX; t.gridY = gridY; }
    const circle = worldTokenNodes.get(color);
    if (circle) {
        circle.position({ x: (gridX + 0.5) * GRID_SIZE, y: (gridY + 0.5) * GRID_SIZE });
        if (dynamicLayer) dynamicLayer.batchDraw();
    }
});

socket.on('token:clearAll', () => {
    worldTokensData.length = 0;
    worldTokenNodes.forEach(node => node.destroy());
    worldTokenNodes.clear();
    if (dynamicLayer) dynamicLayer.batchDraw();
});

socket.on('token:remove', (color) => {
    const idx = worldTokensData.findIndex(t => t.color === color);
    if (idx !== -1) worldTokensData.splice(idx, 1);
    const circle = worldTokenNodes.get(color);
    if (circle) { circle.destroy(); worldTokenNodes.delete(color); }
    if (dynamicLayer) dynamicLayer.batchDraw();
});

socket.on('npc:spawn', ({ id, gridX, gridY, color }) => {
    const npcData = { id, gridX, gridY, color };
    worldNpcsData.push(npcData);
    if (dynamicLayer) renderWorldNpc(npcData);
});

socket.on('npc:move', ({ id, gridX, gridY }) => {
    const n = worldNpcsData.find(n => n.id === id);
    if (n) { n.gridX = gridX; n.gridY = gridY; }
    const circle = worldNpcNodes.get(id);
    if (circle) {
        circle.position({ x: (gridX + 0.5) * GRID_SIZE, y: (gridY + 0.5) * GRID_SIZE });
        if (dynamicLayer) dynamicLayer.batchDraw();
    }
});

socket.on('npc:remove', (id) => {
    const idx = worldNpcsData.findIndex(n => n.id === id);
    if (idx !== -1) worldNpcsData.splice(idx, 1);
    const circle = worldNpcNodes.get(id);
    if (circle) { circle.destroy(); worldNpcNodes.delete(id); }
    if (dynamicLayer) dynamicLayer.batchDraw();
});

socket.on('npc:clearAll', () => {
    worldNpcsData.length = 0;
    worldNpcNodes.forEach(node => node.destroy());
    worldNpcNodes.clear();
    if (dynamicLayer) dynamicLayer.batchDraw();
});

// ===== 服务端同步：笔画 / 矩形 =====
socket.on('draw:liveStroke', ({ id, points, color, strokeWidth }) => {
    if (!drawingLayer) return;
    let liveLine = liveStrokeNodes.get(id);
    if (!liveLine) {
        liveLine = new Konva.Line({
            points, stroke: color, strokeWidth,
            lineCap: 'round', lineJoin: 'round',
            listening: false, opacity: 0.65,
        });
        drawingLayer.add(liveLine);
        liveStrokeNodes.set(id, liveLine);
    } else {
        liveLine.points(points);
    }
    drawingLayer.batchDraw();
});

socket.on('draw:freeStroke', (data) => {
    // 收到最终笔画时移除实时预览节点
    const liveNode = liveStrokeNodes.get(data.id);
    if (liveNode) { liveNode.destroy(); liveStrokeNodes.delete(data.id); }
    if (!worldDrawingsData.some(d => d.id === data.id)) worldDrawingsData.push(data);
    if (drawingLayer) renderWorldFreeStroke(data);
});

socket.on('draw:rect', (data) => {
    if (!worldRectsData.some(r => r.id === data.id)) worldRectsData.push(data);
    if (drawingLayer) renderWorldRect(data);
});

socket.on('draw:remove', (id) => {
    const dIdx = worldDrawingsData.findIndex(d => d.id === id);
    if (dIdx !== -1) worldDrawingsData.splice(dIdx, 1);
    const dNode = worldDrawingNodes.get(id);
    if (dNode) { dNode.destroy(); worldDrawingNodes.delete(id); if (drawingLayer) drawingLayer.batchDraw(); }
    const rIdx = worldRectsData.findIndex(r => r.id === id);
    if (rIdx !== -1) worldRectsData.splice(rIdx, 1);
    const rNode = worldRectNodes.get(id);
    if (rNode) { rNode.destroy(); worldRectNodes.delete(id); if (drawingLayer) drawingLayer.batchDraw(); }
});

socket.on('draw:clearAll', () => {
    worldDrawingsData.length = 0;
    worldRectsData.length = 0;
    worldDrawingNodes.forEach(node => node.destroy());
    worldDrawingNodes.clear();
    worldRectNodes.forEach(node => node.destroy());
    worldRectNodes.clear();
    liveStrokeNodes.forEach(node => node.destroy());
    liveStrokeNodes.clear();
    if (drawingLayer) drawingLayer.batchDraw();
});

// ===== 服务端同步：迷雾 =====
socket.on('fog:added', (fogRect) => {
    if (!worldFogData.some(f => f.id === fogRect.id)) worldFogData.push(fogRect);
    if (fogLayer) renderWorldFog(fogRect);
});

socket.on('fog:removed', ({ id }) => {
    const idx = worldFogData.findIndex(f => f.id === id);
    if (idx !== -1) worldFogData.splice(idx, 1);
    const node = worldFogNodes.get(id);
    if (node) { node.destroy(); worldFogNodes.delete(id); }
    if (fogLayer) fogLayer.batchDraw();
});

// ===== 服务端同步：地图与地图资产 =====

// 资产上传确认 → 刷新资产库 + 触发放置
socket.on('mapAsset:uploaded', ({ assetId }) => {
    renderAssetLibrary();
    const cb = pendingAssetUpload.get(assetId);
    if (cb) { pendingAssetUpload.delete(assetId); cb(); }
});

// 资产按需拉取响应 → 缓存并渲染等待中的地图 + 刷新资产库
socket.on('mapAsset:fetched', ({ assetId, base64, originalWidth, originalHeight }) => {
    mapAssetCache[assetId] = { base64, originalWidth, originalHeight };
    renderAssetLibrary();
    placedMapsData.forEach(placed => {
        if (placed.assetId === assetId && !placedMapNodes.has(placed.id) && staticLayer) {
            renderPlacedMap(placed);
        }
    });
});

// 服务端广播：地图被放置（DM 自己的操作也会收到）
socket.on('placedMap:added', (placedData) => {
    placedMapsData.push(placedData);
    if (mapAssetCache[placedData.assetId] && staticLayer) {
        renderPlacedMap(placedData, true);
        if (isDM) selectPlacedMap(placedData.id);
    } else if (!mapAssetCache[placedData.assetId]) {
        socket.emit('mapAsset:fetch', placedData.assetId);
    }
    if (isDM) focusOnPlacedMap(placedData.assetId);
});

socket.on('placedMap:moved', ({ id, gridX, gridY, movedFogRects, movedTokens, movedNpcs, movedFreeDrawings, movedRects }) => {
    const placed = placedMapsData.find(m => m.id === id);
    if (placed) { placed.gridX = gridX; placed.gridY = gridY; }
    const node = placedMapNodes.get(id);
    if (node) {
        node.position({ x: gridX * GRID_SIZE, y: gridY * GRID_SIZE });
        updatePlacedMapOverlay(id);
        if (staticLayer) staticLayer.batchDraw();
    }
    if (Array.isArray(movedFogRects) && movedFogRects.length > 0) {
        movedFogRects.forEach(({ id: fid, x, y }) => {
            const fog = worldFogData.find(f => f.id === fid);
            if (fog) { fog.x = x; fog.y = y; }
            const fogNode = worldFogNodes.get(fid);
            if (fogNode) fogNode.position({ x, y });
        });
        if (fogLayer) fogLayer.batchDraw();
    }
    if (Array.isArray(movedTokens) && movedTokens.length > 0) {
        movedTokens.forEach(({ id: tid, gridX: gx, gridY: gy }) => {
            const t = worldTokensData.find(t => t.color === tid);
            if (t) { t.gridX = gx; t.gridY = gy; }
            const tNode = worldTokenNodes.get(tid);
            if (tNode) tNode.position({ x: (gx + 0.5) * GRID_SIZE, y: (gy + 0.5) * GRID_SIZE });
        });
        if (dynamicLayer) dynamicLayer.batchDraw();
    }
    if (Array.isArray(movedNpcs) && movedNpcs.length > 0) {
        movedNpcs.forEach(({ id: nid, gridX: gx, gridY: gy }) => {
            const n = worldNpcsData.find(n => n.id === nid);
            if (n) { n.gridX = gx; n.gridY = gy; }
            const nNode = worldNpcNodes.get(nid);
            if (nNode) nNode.position({ x: (gx + 0.5) * GRID_SIZE, y: (gy + 0.5) * GRID_SIZE });
        });
        if (dynamicLayer) dynamicLayer.batchDraw();
    }
    if (Array.isArray(movedFreeDrawings) && movedFreeDrawings.length > 0) {
        movedFreeDrawings.forEach(({ id: did, points: newPts }) => {
            const d = worldDrawingsData.find(d => d.id === did);
            if (d) d.points = newPts;
            const dNode = worldDrawingNodes.get(did);
            if (dNode) dNode.points(newPts);
        });
        if (drawingLayer) drawingLayer.batchDraw();
    }
    if (Array.isArray(movedRects) && movedRects.length > 0) {
        movedRects.forEach(({ id: rid, gridX: gx, gridY: gy }) => {
            const r = worldRectsData.find(r => r.id === rid);
            if (r) { r.gridX = gx; r.gridY = gy; }
            const rNode = worldRectNodes.get(rid);
            if (rNode) rNode.position({ x: gx * GRID_SIZE, y: gy * GRID_SIZE });
        });
        if (drawingLayer) drawingLayer.batchDraw();
    }
});

socket.on('placedMap:resized', ({ id, gridWidth, scaledFogRects, scaledTokens, scaledNpcs, scaledFreeDrawings, scaledRects }) => {
    const placed = placedMapsData.find(m => m.id === id);
    if (!placed) return;
    placed.gridWidth = gridWidth;
    const node = placedMapNodes.get(id);
    if (!node) return;
    const asset = mapAssetCache[placed.assetId];
    if (!asset) return;
    const ratio = asset.originalHeight / asset.originalWidth;
    node.width(gridWidth * GRID_SIZE);
    node.height(gridWidth * ratio * GRID_SIZE);
    updatePlacedMapOverlay(id);
    if (staticLayer) staticLayer.batchDraw();
    if (Array.isArray(scaledFogRects) && scaledFogRects.length > 0) {
        scaledFogRects.forEach(({ id: fid, x, y, w, h }) => {
            const fog = worldFogData.find(f => f.id === fid);
            if (fog) { fog.x = x; fog.y = y; fog.w = w; fog.h = h; }
            const fogNode = worldFogNodes.get(fid);
            if (fogNode) fogNode.setAttrs({ x, y, width: w, height: h });
        });
        if (fogLayer) fogLayer.batchDraw();
    }
    if (Array.isArray(scaledTokens) && scaledTokens.length > 0) {
        scaledTokens.forEach(({ id: tid, gridX: gx, gridY: gy }) => {
            const t = worldTokensData.find(t => t.color === tid);
            if (t) { t.gridX = gx; t.gridY = gy; }
            const tNode = worldTokenNodes.get(tid);
            if (tNode) tNode.position({ x: (gx + 0.5) * GRID_SIZE, y: (gy + 0.5) * GRID_SIZE });
        });
        if (dynamicLayer) dynamicLayer.batchDraw();
    }
    if (Array.isArray(scaledNpcs) && scaledNpcs.length > 0) {
        scaledNpcs.forEach(({ id: nid, gridX: gx, gridY: gy }) => {
            const n = worldNpcsData.find(n => n.id === nid);
            if (n) { n.gridX = gx; n.gridY = gy; }
            const nNode = worldNpcNodes.get(nid);
            if (nNode) nNode.position({ x: (gx + 0.5) * GRID_SIZE, y: (gy + 0.5) * GRID_SIZE });
        });
        if (dynamicLayer) dynamicLayer.batchDraw();
    }
    if (Array.isArray(scaledFreeDrawings) && scaledFreeDrawings.length > 0) {
        scaledFreeDrawings.forEach(({ id: did, points: newPts }) => {
            const d = worldDrawingsData.find(d => d.id === did);
            if (d) d.points = newPts;
            const dNode = worldDrawingNodes.get(did);
            if (dNode) dNode.points(newPts);
        });
        if (drawingLayer) drawingLayer.batchDraw();
    }
    if (Array.isArray(scaledRects) && scaledRects.length > 0) {
        scaledRects.forEach(({ id: rid, gridX: gx, gridY: gy, gridW: gW, gridH: gH }) => {
            const r = worldRectsData.find(r => r.id === rid);
            if (r) { r.gridX = gx; r.gridY = gy; r.gridW = gW; r.gridH = gH; }
            const rNode = worldRectNodes.get(rid);
            if (rNode) rNode.setAttrs({ x: gx * GRID_SIZE, y: gy * GRID_SIZE, width: gW * GRID_SIZE, height: gH * GRID_SIZE });
        });
        if (drawingLayer) drawingLayer.batchDraw();
    }
});

socket.on('placedMap:lockSet', ({ id, isLocked }) => {
    const placed = placedMapsData.find(m => m.id === id);
    if (placed) placed.isLocked = isLocked;
    const node = placedMapNodes.get(id);
    if (node && isDM) node.draggable(!isLocked);
    const overlay = placedMapOverlays.get(id);
    if (overlay) {
        setCtrlIcon(overlay.lockBtn, isLocked ? 'lock-fill' : 'unlock');
        overlay.lockBtn.title = isLocked ? '点击解锁' : '点击锁定';
        overlay.lockBtn.classList.toggle('locked', isLocked);
        // 若当前正在 hover，刷新 delete/resize 可见性（锁定后隐藏，解锁后显示）
        if (overlay.isHovered) overlay.showBtns();
    }
});

socket.on('placedMap:boundSet', ({ id, isBound }) => {
    const placed = placedMapsData.find(m => m.id === id);
    if (placed) placed.isBound = isBound;
    const overlay = placedMapOverlays.get(id);
    if (overlay && overlay.bindBtn) {
        setCtrlIcon(overlay.bindBtn, isBound ? 'pin-angle-fill' : 'pin-angle');
        overlay.bindBtn.title = isBound ? '对象已绑定（点击解绑）' : '对象未绑定（点击绑定）';
        overlay.bindBtn.classList.toggle('unbound', !isBound);
    }
});

// 自定义 NPC 颜色输入（change 而非 input，避免每次滑动都生成）
document.getElementById('npc-custom-color-input').addEventListener('change', (e) => {
    if (!isDM) return;
    spawnNPCWithColor(e.target.value);
});

socket.on('placedMap:removed', (id) => {
    const idx = placedMapsData.findIndex(m => m.id === id);
    if (idx !== -1) placedMapsData.splice(idx, 1);
    const node = placedMapNodes.get(id);
    if (node) { node.destroy(); placedMapNodes.delete(id); if (staticLayer) staticLayer.batchDraw(); }
    const overlay = placedMapOverlays.get(id);
    if (overlay) { overlay.wrap.remove(); placedMapOverlays.delete(id); }
    if (selectedPlacedMapId === id) selectedPlacedMapId = null;
});

// 资产库删除广播：清除缓存 + 销毁所有对应地图实例节点
socket.on('mapAsset:removed', ({ assetId }) => {
    delete mapAssetCache[assetId];
    const removedIds = placedMapsData.filter(m => m.assetId === assetId).map(m => m.id);
    removedIds.forEach(id => {
        const idx = placedMapsData.findIndex(m => m.id === id);
        if (idx !== -1) placedMapsData.splice(idx, 1);
        const node = placedMapNodes.get(id);
        if (node) { node.destroy(); placedMapNodes.delete(id); }
        const overlay = placedMapOverlays.get(id);
        if (overlay) { overlay.wrap.remove(); placedMapOverlays.delete(id); }
        if (selectedPlacedMapId === id) selectedPlacedMapId = null;
    });
    if (staticLayer && removedIds.length > 0) staticLayer.batchDraw();
    renderAssetLibrary();
});

// 撤销/重做后服务端广播完整世界快照，全员重渲
socket.on('world:sync', (world) => {
    // 更新本地数据数组
    placedMapsData.length = 0;
    worldTokensData.length = 0;
    worldNpcsData.length = 0;
    worldDrawingsData.length = 0;
    worldRectsData.length = 0;
    worldFogData.length = 0;
    (world.placedMaps || []).forEach(m => placedMapsData.push(m));
    (world.tokens || []).forEach(t => worldTokensData.push(t));
    (world.npcs || []).forEach(n => worldNpcsData.push(n));
    (world.freeDrawings || []).forEach(d => worldDrawingsData.push(d));
    (world.rects || []).forEach(r => worldRectsData.push(r));
    (world.fogRects || []).forEach(f => worldFogData.push(f));

    if (konvaStage) {
        // 销毁所有 Konva 节点
        placedMapNodes.forEach(node => node.destroy());
        placedMapNodes.clear();
        placedMapOverlays.forEach(ov => ov.wrap.remove());
        placedMapOverlays.clear();
        selectedPlacedMapId = null;
        worldTokenNodes.forEach(node => node.destroy());
        worldTokenNodes.clear();
        worldNpcNodes.forEach(node => node.destroy());
        worldNpcNodes.clear();
        worldDrawingNodes.forEach(node => node.destroy());
        worldDrawingNodes.clear();
        worldRectNodes.forEach(node => node.destroy());
        worldRectNodes.clear();
        liveStrokeNodes.forEach(node => node.destroy());
        liveStrokeNodes.clear();
        worldFogNodes.forEach(node => node.destroy());
        worldFogNodes.clear();
        renderPendingWorldObjects();
    }
    // 按需拉取缺失的地图资产（undo 后可能出现之前未缓存的资产）
    (world.placedMaps || []).forEach(pm => {
        if (!mapAssetCache[pm.assetId]) socket.emit('mapAsset:fetch', pm.assetId);
    });
});
