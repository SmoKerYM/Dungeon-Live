/*
 * 地图：资产库、上传与放置、拖动（带着包住的对象一起走）、四角控件（锁定 / 粘滞 / 删除 / 缩放手柄）。
 */

// ===== DM 地图放置 / 拖动吸附 / 锁定 / 删除 =====
function genPlacedMapId() { return `pm_${Date.now()}_${++placedMapSeq}`; }
function genMapAssetId() { return `ma_${Date.now()}_${++mapAssetSeq}`; }

// ===== 地图资产库 =====
function renderAssetLibrary() {
    if (isDM) {
        const lib = document.getElementById('world-asset-library');
        if (!lib) return;
        lib.innerHTML = '';
        Object.entries(mapAssetCache).forEach(([assetId, asset]) => {
            const item = document.createElement('div');
            item.className = 'asset-thumb-item';
            item.title = '点击聚焦到该地图';
            const img = document.createElement('img');
            img.src = asset.base64;
            img.alt = '地图缩略图';
            const removeBtn = document.createElement('button');
            removeBtn.className = 'asset-thumb-remove';
            removeBtn.textContent = '×';
            removeBtn.title = '删除资产';
            removeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                removeMapAsset(assetId);
            });
            item.addEventListener('click', () => focusOnPlacedMap(assetId));
            item.appendChild(img);
            item.appendChild(removeBtn);
            lib.appendChild(item);
        });
    } else {
        const lib = document.getElementById('player-asset-library');
        if (!lib) return;
        lib.innerHTML = '';
        Object.entries(mapAssetCache).forEach(([assetId, asset]) => {
            const item = document.createElement('div');
            item.className = 'asset-thumb-item';
            item.title = '点击聚焦到该地图';
            const img = document.createElement('img');
            img.src = asset.base64;
            img.alt = '地图缩略图';
            item.addEventListener('click', () => focusOnPlacedMap(assetId));
            item.appendChild(img);
            lib.appendChild(item);
        });
    }
}

function removeMapAsset(assetId) {
    if (!isDM) return;
    if (!confirm('删除该地图资产会同步删除所有已放置的对应地图实例，确认删除？')) return;
    socket.emit('mapAsset:remove', assetId);
}

function onAddWorldMapClick() {
    if (!isDM) return;
    if (!konvaStage) initKonvaWorld();
    document.getElementById('world-file-input').click();
}

// 文件选择 -> 读取为 Base64 -> 解析尺寸 -> 在视口中央放置
document.getElementById('world-file-input').addEventListener('change', (e) => {
    if (!isDM) return;
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
        const base64 = ev.target.result;
        const img = new Image();
        img.onload = () => {
            const assetId = genMapAssetId();
            mapAssetCache[assetId] = {
                base64,
                originalWidth: img.naturalWidth,
                originalHeight: img.naturalHeight,
            };
            pendingAssetUpload.set(assetId, () => placeMapAtViewportCenter(assetId));
            socket.emit('mapAsset:upload', {
                assetId,
                base64,
                originalWidth: img.naturalWidth,
                originalHeight: img.naturalHeight,
            });
        };
        img.onerror = () => console.error('地图图片解析失败');
        img.src = base64;
    };
    reader.onerror = () => console.error('地图文件读取失败');
    reader.readAsDataURL(file);
    e.target.value = '';
});

function placeMapAtViewportCenter(assetId) {
    if (!isDM) return;
    const asset = mapAssetCache[assetId];
    if (!asset) return;
    if (!konvaStage) initKonvaWorld();

    const scale = konvaStage.scaleX();
    const centerWorld = {
        x: (konvaStage.width() / 2 - konvaStage.x()) / scale,
        y: (konvaStage.height() / 2 - konvaStage.y()) / scale,
    };
    const gridWidth = 20;
    const ratio = asset.originalHeight / asset.originalWidth;
    const gridHeight = gridWidth * ratio;
    const center = worldToGrid(centerWorld.x, centerWorld.y);
    const snapped = snapToGrid(center.gx - gridWidth / 2, center.gy - gridHeight / 2);
    socket.emit('placedMap:add', {
        id: genPlacedMapId(),
        assetId,
        gridX: snapped.gx,
        gridY: snapped.gy,
        gridWidth,
        isLocked: false,
        isBound: true,
    });
}

function showToast(msg) {
    const container = document.getElementById('world-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.textContent = msg;
    toast.style.cssText = 'position:absolute;top:20px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,0.75);color:#fff;padding:6px 16px;border-radius:6px;font-size:13px;z-index:100;pointer-events:none;transition:opacity 0.4s;';
    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 400);
    }, 1600);
}

function focusOnPlacedMap(assetId) {
    const placed = placedMapsData.find(m => m.assetId === assetId);
    if (!placed) {
        if (isDM) {
            placeMapAtViewportCenter(assetId);
            showToast('无对应地图实例，已生成新的');
        } else {
            showToast('DM还没有放置该地图');
        }
        return;
    }
    if (!konvaStage) return;
    const asset = mapAssetCache[assetId];
    if (!asset) return;
    const ratio = asset.originalHeight / asset.originalWidth;
    const worldW = placed.gridWidth * GRID_SIZE;
    const worldH = placed.gridWidth * ratio * GRID_SIZE;
    const stageW = konvaStage.width();
    const stageH = konvaStage.height();
    let scale = Math.min(stageW / worldW, stageH / worldH) * 0.9;
    scale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, scale));
    const mapWorldX = placed.gridX * GRID_SIZE;
    const mapWorldY = placed.gridY * GRID_SIZE;
    const tx = stageW / 2 - (mapWorldX + worldW / 2) * scale;
    const ty = stageH / 2 - (mapWorldY + worldH / 2) * scale;
    konvaStage.scale({ x: scale, y: scale });
    konvaStage.position({ x: tx, y: ty });
    const node = placedMapNodes.get(placed.id);
    if (node) { node.moveToTop(); staticLayer.batchDraw(); }
    onStageTransformChanged();
}

function renderPlacedMap(placed, bringToTop = false) {
    const asset = mapAssetCache[placed.assetId];
    if (!asset) return;
    const ratio = asset.originalHeight / asset.originalWidth;
    const imgEl = new Image();
    imgEl.onload = () => {
        const node = new Konva.Image({
            id: placed.id,
            name: 'placed-map',
            x: placed.gridX * GRID_SIZE,
            y: placed.gridY * GRID_SIZE,
            width: placed.gridWidth * GRID_SIZE,
            height: placed.gridWidth * ratio * GRID_SIZE,
            image: imgEl,
            draggable: isDM && !placed.isLocked,
            listening: isDM,
        });
        node.on('mousedown touchstart', (e) => {
            if (!isDM) return;
            e.cancelBubble = true;       // 阻止冒泡到 stage 触发其 drag
            selectPlacedMap(placed.id);
        });
        node.on('dragstart', () => {
            const wrappedFog = getFogRectsWrappedByMap(placed).map(f => ({ id: f.id, origX: f.x, origY: f.y }));
            fogDragStartData = {
                origWorldX: placed.gridX * GRID_SIZE,
                origWorldY: placed.gridY * GRID_SIZE,
                wrappedFog,
            };
            if (placed.isBound) {
                const wrapped = getWrappedObjects(placed);
                fogDragStartData.wrappedTokens = wrapped.tokens.map(t => ({ color: t.color, origGX: t.gridX, origGY: t.gridY }));
                fogDragStartData.wrappedNpcs = wrapped.npcs.map(n => ({ id: n.id, origGX: n.gridX, origGY: n.gridY }));
                fogDragStartData.wrappedDrawings = wrapped.freeDrawings.map(d => ({ id: d.id, origPoints: d.points.slice() }));
                fogDragStartData.wrappedRects = wrapped.rects.map(r => ({ id: r.id, origGX: r.gridX, origGY: r.gridY }));
            }
        });
        node.on('dragmove', () => {
            updatePlacedMapOverlay(placed.id);
            if (!fogDragStartData) return;
            const dx = node.x() - fogDragStartData.origWorldX;
            const dy = node.y() - fogDragStartData.origWorldY;
            if (fogDragStartData.wrappedFog.length > 0) {
                fogDragStartData.wrappedFog.forEach(({ id: fid, origX, origY }) => {
                    const fogNode = worldFogNodes.get(fid);
                    if (fogNode) fogNode.position({ x: origX + dx, y: origY + dy });
                });
                if (fogLayer) fogLayer.batchDraw();
            }
            if (placed.isBound && fogDragStartData.wrappedTokens) {
                fogDragStartData.wrappedTokens.forEach(({ color, origGX, origGY }) => {
                    const tNode = worldTokenNodes.get(color);
                    if (tNode) tNode.position({ x: (origGX + 0.5) * GRID_SIZE + dx, y: (origGY + 0.5) * GRID_SIZE + dy });
                });
                fogDragStartData.wrappedNpcs.forEach(({ id: nid, origGX, origGY }) => {
                    const nNode = worldNpcNodes.get(nid);
                    if (nNode) nNode.position({ x: (origGX + 0.5) * GRID_SIZE + dx, y: (origGY + 0.5) * GRID_SIZE + dy });
                });
                fogDragStartData.wrappedDrawings.forEach(({ id: did, origPoints }) => {
                    const dNode = worldDrawingNodes.get(did);
                    if (dNode) dNode.points(origPoints.map((v, i) => i % 2 === 0 ? v + dx : v + dy));
                });
                fogDragStartData.wrappedRects.forEach(({ id: rid, origGX, origGY }) => {
                    const rNode = worldRectNodes.get(rid);
                    if (rNode) rNode.position({ x: origGX * GRID_SIZE + dx, y: origGY * GRID_SIZE + dy });
                });
                if (fogDragStartData.wrappedTokens.length || fogDragStartData.wrappedNpcs.length) dynamicLayer.batchDraw();
                if (fogDragStartData.wrappedDrawings.length || fogDragStartData.wrappedRects.length) drawingLayer.batchDraw();
            }
        });
        node.on('dragend', () => {
            const snapped = snapToGrid(node.x() / GRID_SIZE, node.y() / GRID_SIZE);
            const dgx = snapped.gx - placed.gridX;
            const dgy = snapped.gy - placed.gridY;
            // fog 强制联动（始终计算，placed 仍为旧坐标）
            const movedFogRects = getFogRectsWrappedByMap(placed).map(f => ({
                id: f.id, x: f.x + dgx * GRID_SIZE, y: f.y + dgy * GRID_SIZE,
            }));
            // isBound：四类对象联动
            let movedTokens = [], movedNpcs = [], movedFreeDrawings = [], movedRects = [];
            if (placed.isBound) {
                const wrapped = getWrappedObjects(placed);
                movedTokens = wrapped.tokens.map(t => ({ id: t.color, gridX: t.gridX + dgx, gridY: t.gridY + dgy }));
                movedNpcs = wrapped.npcs.map(n => ({ id: n.id, gridX: n.gridX + dgx, gridY: n.gridY + dgy }));
                movedFreeDrawings = wrapped.freeDrawings.map(d => ({
                    id: d.id,
                    points: d.points.map((v, i) => i % 2 === 0 ? v + dgx * GRID_SIZE : v + dgy * GRID_SIZE),
                }));
                movedRects = wrapped.rects.map(r => ({ id: r.id, gridX: r.gridX + dgx, gridY: r.gridY + dgy }));
            }
            // 更新 placed 坐标
            placed.gridX = snapped.gx;
            placed.gridY = snapped.gy;
            node.position({ x: placed.gridX * GRID_SIZE, y: placed.gridY * GRID_SIZE });
            // 乐观应用迷雾移动
            movedFogRects.forEach(({ id: fid, x, y }) => {
                const fog = worldFogData.find(f => f.id === fid);
                if (fog) { fog.x = x; fog.y = y; }
                const fogNode = worldFogNodes.get(fid);
                if (fogNode) fogNode.position({ x, y });
            });
            if (movedFogRects.length > 0 && fogLayer) fogLayer.batchDraw();
            // 乐观应用四类对象移动
            if (placed.isBound) {
                movedTokens.forEach(({ id: tid, gridX: gx, gridY: gy }) => {
                    const t = worldTokensData.find(t => t.color === tid);
                    if (t) { t.gridX = gx; t.gridY = gy; }
                    const tNode = worldTokenNodes.get(tid);
                    if (tNode) tNode.position({ x: (gx + 0.5) * GRID_SIZE, y: (gy + 0.5) * GRID_SIZE });
                });
                movedNpcs.forEach(({ id: nid, gridX: gx, gridY: gy }) => {
                    const n = worldNpcsData.find(n => n.id === nid);
                    if (n) { n.gridX = gx; n.gridY = gy; }
                    const nNode = worldNpcNodes.get(nid);
                    if (nNode) nNode.position({ x: (gx + 0.5) * GRID_SIZE, y: (gy + 0.5) * GRID_SIZE });
                });
                movedFreeDrawings.forEach(({ id: did, points: newPts }) => {
                    const d = worldDrawingsData.find(d => d.id === did);
                    if (d) d.points = newPts;
                    const dNode = worldDrawingNodes.get(did);
                    if (dNode) dNode.points(newPts);
                });
                movedRects.forEach(({ id: rid, gridX: gx, gridY: gy }) => {
                    const r = worldRectsData.find(r => r.id === rid);
                    if (r) { r.gridX = gx; r.gridY = gy; }
                    const rNode = worldRectNodes.get(rid);
                    if (rNode) rNode.position({ x: gx * GRID_SIZE, y: gy * GRID_SIZE });
                });
                if ((movedTokens.length || movedNpcs.length) && dynamicLayer) dynamicLayer.batchDraw();
                if ((movedFreeDrawings.length || movedRects.length) && drawingLayer) drawingLayer.batchDraw();
            }
            updatePlacedMapOverlay(placed.id);
            socket.emit('placedMap:move', {
                id: placed.id, gridX: placed.gridX, gridY: placed.gridY,
                movedFogRects, movedTokens, movedNpcs, movedFreeDrawings, movedRects,
            });
        });
        staticLayer.add(node);
        if (bringToTop) { node.moveToTop(); } else { node.moveToBottom(); }
        placedMapNodes.set(placed.id, node);
        if (isDM) {
            createOverlayForPlacedMap(placed);
            const ov = placedMapOverlays.get(placed.id);
            if (ov) {
                node.on('mouseenter', ov.showBtns);
                node.on('mouseleave', ov.scheduleHide);
            }
        }
        updatePlacedMapOverlay(placed.id);
    };
    imgEl.onerror = () => console.error('Konva.Image 加载失败:', placed.id);
    imgEl.src = asset.base64;
}

// 四角控件统一用矢量图标，别混 emoji
function setCtrlIcon(el, iconName) {
    el.innerHTML = `<sl-icon name="${iconName}"></sl-icon>`;
}

function createOverlayForPlacedMap(placed) {
    const wrap = document.createElement('div');
    wrap.dataset.mapid = placed.id;

    const lockBtn = document.createElement('button');
    lockBtn.className = 'placed-map-lock' + (placed.isLocked ? ' locked' : '');
    setCtrlIcon(lockBtn, placed.isLocked ? 'lock-fill' : 'unlock');
    lockBtn.title = placed.isLocked ? '点击解锁' : '点击锁定';
    lockBtn.style.display = 'none';
    lockBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        togglePlacedMapLock(placed.id);
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'placed-map-delete';
    setCtrlIcon(deleteBtn, 'trash3-fill');
    deleteBtn.title = '删除该地图';
    deleteBtn.style.display = 'none';
    deleteBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        removePlacedMap(placed.id);
    });

    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'placed-map-resize';
    resizeHandle.title = '拖动缩放地图';
    resizeHandle.style.display = 'none';
    resizeHandle.addEventListener('mousedown', (ev) => startResize(ev, placed.id));

    const initialBound = placed.isBound !== false;
    const bindBtn = document.createElement('button');
    bindBtn.className = 'placed-map-bind' + (initialBound ? '' : ' unbound');
    setCtrlIcon(bindBtn, initialBound ? 'pin-angle-fill' : 'pin-angle');
    bindBtn.title = initialBound ? '对象已绑定（点击解绑）' : '对象未绑定（点击绑定）';
    bindBtn.style.display = 'none';
    bindBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        togglePlacedMapBound(placed.id);
    });

    const sizeLabel = document.createElement('div');
    sizeLabel.className = 'placed-map-size-label';
    sizeLabel.style.display = 'none';

    wrap.appendChild(lockBtn);
    wrap.appendChild(deleteBtn);
    wrap.appendChild(resizeHandle);
    wrap.appendChild(bindBtn);
    wrap.appendChild(sizeLabel);
    placedMapOverlaysEl.appendChild(wrap);

    const ov = { wrap, lockBtn, deleteBtn, resizeHandle, bindBtn, sizeLabel, hoverTimer: null, isHovered: false };

    ov.showBtns = function() {
        clearTimeout(ov.hoverTimer);
        ov.isHovered = true;
        const pm = placedMapsData.find(m => m.id === placed.id);
        lockBtn.style.display = '';
        bindBtn.style.display = '';
        const unlocked = pm && !pm.isLocked;
        deleteBtn.style.display = unlocked ? '' : 'none';
        resizeHandle.style.display = unlocked ? '' : 'none';
    };

    ov.scheduleHide = function() {
        ov.hoverTimer = setTimeout(() => {
            if (resizeState && resizeState.mapId === placed.id) return;
            ov.isHovered = false;
            lockBtn.style.display = 'none';
            deleteBtn.style.display = 'none';
            resizeHandle.style.display = 'none';
            bindBtn.style.display = 'none';
        }, 120);
    };

    [lockBtn, deleteBtn, resizeHandle, bindBtn].forEach(el => {
        el.addEventListener('mouseenter', () => clearTimeout(ov.hoverTimer));
        el.addEventListener('mouseleave', ov.scheduleHide);
    });

    placedMapOverlays.set(placed.id, ov);
}

function updatePlacedMapOverlay(mapId) {
    const overlay = placedMapOverlays.get(mapId);
    const node = placedMapNodes.get(mapId);
    if (!overlay || !node || !konvaStage) return;
    const scale = konvaStage.scaleX();
    const screenLeft = konvaStage.x() + node.x() * scale;
    const screenTop = konvaStage.y() + node.y() * scale;
    const screenRight = screenLeft + node.width() * scale;
    const screenBottom = screenTop + node.height() * scale;
    const inset = 6;
    const btnSize = 28;
    const handleSize = 18;
    overlay.lockBtn.style.left = `${screenLeft + inset}px`;
    overlay.lockBtn.style.top = `${screenTop + inset}px`;
    overlay.deleteBtn.style.left = `${screenRight - inset - btnSize}px`;
    overlay.deleteBtn.style.top = `${screenTop + inset}px`;
    overlay.resizeHandle.style.left = `${screenRight - inset - handleSize}px`;
    overlay.resizeHandle.style.top = `${screenBottom - inset - handleSize}px`;
    overlay.sizeLabel.style.left = `${(screenLeft + screenRight) / 2}px`;
    overlay.sizeLabel.style.top = `${(screenTop + screenBottom) / 2}px`;
    if (overlay.bindBtn) {
        overlay.bindBtn.style.left = `${screenLeft + inset}px`;
        overlay.bindBtn.style.top = `${screenBottom - inset - btnSize}px`;
    }
}

function updateAllPlacedMapOverlays() {
    for (const mapId of placedMapOverlays.keys()) updatePlacedMapOverlay(mapId);
}

function setPlacedMapSelectionUI(mapId, selected) {
    const overlay = placedMapOverlays.get(mapId);
    if (!overlay) return;
    if (!selected) overlay.sizeLabel.style.display = 'none';
}

function selectPlacedMap(mapId) {
    if (!isDM) return;
    if (selectedPlacedMapId === mapId) return;
    if (selectedPlacedMapId) setPlacedMapSelectionUI(selectedPlacedMapId, false);
    selectedPlacedMapId = mapId;
    setPlacedMapSelectionUI(mapId, true);
    updatePlacedMapOverlay(mapId);
}

function deselectPlacedMap() {
    if (!selectedPlacedMapId) return;
    setPlacedMapSelectionUI(selectedPlacedMapId, false);
    selectedPlacedMapId = null;
}

function togglePlacedMapLock(mapId) {
    if (!isDM) return;
    const placed = placedMapsData.find(m => m.id === mapId);
    if (!placed) return;
    socket.emit('placedMap:setLock', { id: mapId, isLocked: !placed.isLocked });
}

function togglePlacedMapBound(mapId) {
    if (!isDM) return;
    const placed = placedMapsData.find(m => m.id === mapId);
    if (!placed) return;
    socket.emit('placedMap:setBound', { id: mapId, isBound: !placed.isBound });
}

// ===== 地图缩放（右下角手柄拖拽，保持宽高比，松手吸附到整数格宽） =====
let resizeState = null;

function startResize(ev, mapId) {
    if (!isDM) return;
    ev.preventDefault();
    ev.stopPropagation();
    const node = placedMapNodes.get(mapId);
    const placed = placedMapsData.find(m => m.id === mapId);
    if (!node || !placed || placed.isLocked) return;
    const wrappedObjs = placed.isBound ? getWrappedObjects(placed) : null;
    resizeState = {
        mapId,
        startPointerX: ev.clientX,
        startWidthWorld: node.width(),
        ratio: node.height() / node.width(),
        scale: konvaStage.scaleX(),
        origGridX: placed.gridX,
        origGridY: placed.gridY,
        isBound: !!placed.isBound,
        wrappedFog: getFogRectsWrappedByMap(placed).map(f => ({ id: f.id, origX: f.x, origY: f.y, origW: f.w, origH: f.h })),
        wrappedTokens:   wrappedObjs ? wrappedObjs.tokens.map(t => ({ color: t.color, origGX: t.gridX, origGY: t.gridY })) : [],
        wrappedNpcs:     wrappedObjs ? wrappedObjs.npcs.map(n => ({ id: n.id, origGX: n.gridX, origGY: n.gridY })) : [],
        wrappedDrawings: wrappedObjs ? wrappedObjs.freeDrawings.map(d => ({ id: d.id, origPoints: d.points.slice() })) : [],
        wrappedRects:    wrappedObjs ? wrappedObjs.rects.map(r => ({ id: r.id, origGX: r.gridX, origGY: r.gridY, origGW: r.gridW, origGH: r.gridH })) : [],
    };
    const overlay = placedMapOverlays.get(mapId);
    if (overlay) {
        overlay.sizeLabel.style.display = '';
        updateSizeLabel(mapId);
    }
    document.addEventListener('mousemove', onResizeMove);
    document.addEventListener('mouseup', onResizeEnd);
}

function onResizeMove(ev) {
    if (!resizeState) return;
    const node = placedMapNodes.get(resizeState.mapId);
    if (!node) return;
    const deltaWorldX = (ev.clientX - resizeState.startPointerX) / resizeState.scale;
    let newWidthWorld = resizeState.startWidthWorld + deltaWorldX;
    if (newWidthWorld < GRID_SIZE) newWidthWorld = GRID_SIZE; // 最小 1 格
    node.width(newWidthWorld);
    node.height(newWidthWorld * resizeState.ratio);
    updatePlacedMapOverlay(resizeState.mapId);
    updateSizeLabel(resizeState.mapId);
    const scaleFactor = newWidthWorld / resizeState.startWidthWorld;
    const mapX1 = resizeState.origGridX * GRID_SIZE;
    const mapY1 = resizeState.origGridY * GRID_SIZE;
    // 实时缩放被包裹的迷雾（DM 端视觉效果，不同步服务端）
    if (resizeState.wrappedFog && resizeState.wrappedFog.length > 0) {
        resizeState.wrappedFog.forEach(({ id: fid, origX, origY, origW, origH }) => {
            const fogNode = worldFogNodes.get(fid);
            if (fogNode) fogNode.setAttrs({
                x: mapX1 + (origX - mapX1) * scaleFactor,
                y: mapY1 + (origY - mapY1) * scaleFactor,
                width: origW * scaleFactor,
                height: origH * scaleFactor,
            });
        });
        if (fogLayer) fogLayer.batchDraw();
    }
    // 实时缩放 isBound 四类对象（仅视觉，dragend 时才落盘）
    if (resizeState.isBound) {
        resizeState.wrappedTokens.forEach(({ color, origGX, origGY }) => {
            const newGX = resizeState.origGridX + (origGX + 0.5 - resizeState.origGridX) * scaleFactor - 0.5;
            const newGY = resizeState.origGridY + (origGY + 0.5 - resizeState.origGridY) * scaleFactor - 0.5;
            const tNode = worldTokenNodes.get(color);
            if (tNode) tNode.position({ x: (newGX + 0.5) * GRID_SIZE, y: (newGY + 0.5) * GRID_SIZE });
        });
        resizeState.wrappedNpcs.forEach(({ id: nid, origGX, origGY }) => {
            const newGX = resizeState.origGridX + (origGX + 0.5 - resizeState.origGridX) * scaleFactor - 0.5;
            const newGY = resizeState.origGridY + (origGY + 0.5 - resizeState.origGridY) * scaleFactor - 0.5;
            const nNode = worldNpcNodes.get(nid);
            if (nNode) nNode.position({ x: (newGX + 0.5) * GRID_SIZE, y: (newGY + 0.5) * GRID_SIZE });
        });
        resizeState.wrappedRects.forEach(({ id: rid, origGX, origGY, origGW, origGH }) => {
            const rNode = worldRectNodes.get(rid);
            if (rNode) rNode.setAttrs({
                x: (resizeState.origGridX + (origGX - resizeState.origGridX) * scaleFactor) * GRID_SIZE,
                y: (resizeState.origGridY + (origGY - resizeState.origGridY) * scaleFactor) * GRID_SIZE,
                width: origGW * scaleFactor * GRID_SIZE,
                height: origGH * scaleFactor * GRID_SIZE,
            });
        });
        resizeState.wrappedDrawings.forEach(({ id: did, origPoints }) => {
            const dNode = worldDrawingNodes.get(did);
            if (dNode) dNode.points(origPoints.map((v, i) =>
                i % 2 === 0 ? mapX1 + (v - mapX1) * scaleFactor : mapY1 + (v - mapY1) * scaleFactor
            ));
        });
        if (resizeState.wrappedTokens.length || resizeState.wrappedNpcs.length) dynamicLayer.batchDraw();
        if (resizeState.wrappedDrawings.length || resizeState.wrappedRects.length) drawingLayer.batchDraw();
    }
    konvaStage.batchDraw();
}

function onResizeEnd() {
    if (!resizeState) return;
    const node = placedMapNodes.get(resizeState.mapId);
    const placed = placedMapsData.find(m => m.id === resizeState.mapId);
    if (node && placed) {
        const gw = Math.max(1, Math.round(node.width() / GRID_SIZE));
        // 缩放前先算被包裹对象（placed.gridWidth 仍为旧值）
        const oldGw = placed.gridWidth;
        const scaleFactor = gw / oldGw;
        const mapX1 = placed.gridX * GRID_SIZE;
        const mapY1 = placed.gridY * GRID_SIZE;
        const scaledFogRects = getFogRectsWrappedByMap(placed).map(f => ({
            id: f.id,
            x: mapX1 + (f.x - mapX1) * scaleFactor,
            y: mapY1 + (f.y - mapY1) * scaleFactor,
            w: f.w * scaleFactor,
            h: f.h * scaleFactor,
        }));
        let scaledTokens = [], scaledNpcs = [], scaledFreeDrawings = [], scaledRects = [];
        if (placed.isBound) {
            const wrapped = getWrappedObjects(placed);
            scaledTokens = wrapped.tokens.map(t => ({
                id: t.color,
                gridX: placed.gridX + (t.gridX + 0.5 - placed.gridX) * scaleFactor - 0.5,
                gridY: placed.gridY + (t.gridY + 0.5 - placed.gridY) * scaleFactor - 0.5,
            }));
            scaledNpcs = wrapped.npcs.map(n => ({
                id: n.id,
                gridX: placed.gridX + (n.gridX + 0.5 - placed.gridX) * scaleFactor - 0.5,
                gridY: placed.gridY + (n.gridY + 0.5 - placed.gridY) * scaleFactor - 0.5,
            }));
            scaledFreeDrawings = wrapped.freeDrawings.map(d => ({
                id: d.id,
                points: d.points.map((v, i) =>
                    i % 2 === 0 ? mapX1 + (v - mapX1) * scaleFactor : mapY1 + (v - mapY1) * scaleFactor
                ),
            }));
            scaledRects = wrapped.rects.map(r => ({
                id: r.id,
                gridX: placed.gridX + (r.gridX - placed.gridX) * scaleFactor,
                gridY: placed.gridY + (r.gridY - placed.gridY) * scaleFactor,
                gridW: r.gridW * scaleFactor,
                gridH: r.gridH * scaleFactor,
            }));
        }
        placed.gridWidth = gw;
        node.width(gw * GRID_SIZE);
        node.height(gw * resizeState.ratio * GRID_SIZE);
        // 乐观应用迷雾缩放
        scaledFogRects.forEach(({ id: fid, x, y, w, h }) => {
            const fog = worldFogData.find(f => f.id === fid);
            if (fog) { fog.x = x; fog.y = y; fog.w = w; fog.h = h; }
            const fogNode = worldFogNodes.get(fid);
            if (fogNode) fogNode.setAttrs({ x, y, width: w, height: h });
        });
        if (scaledFogRects.length > 0 && fogLayer) fogLayer.batchDraw();
        // 乐观应用四类对象缩放
        if (placed.isBound) {
            scaledTokens.forEach(({ id: tid, gridX: gx, gridY: gy }) => {
                const t = worldTokensData.find(t => t.color === tid);
                if (t) { t.gridX = gx; t.gridY = gy; }
                const tNode = worldTokenNodes.get(tid);
                if (tNode) tNode.position({ x: (gx + 0.5) * GRID_SIZE, y: (gy + 0.5) * GRID_SIZE });
            });
            scaledNpcs.forEach(({ id: nid, gridX: gx, gridY: gy }) => {
                const n = worldNpcsData.find(n => n.id === nid);
                if (n) { n.gridX = gx; n.gridY = gy; }
                const nNode = worldNpcNodes.get(nid);
                if (nNode) nNode.position({ x: (gx + 0.5) * GRID_SIZE, y: (gy + 0.5) * GRID_SIZE });
            });
            scaledFreeDrawings.forEach(({ id: did, points: newPts }) => {
                const d = worldDrawingsData.find(d => d.id === did);
                if (d) d.points = newPts;
                const dNode = worldDrawingNodes.get(did);
                if (dNode) dNode.points(newPts);
            });
            scaledRects.forEach(({ id: rid, gridX: gx, gridY: gy, gridW: gW, gridH: gH }) => {
                const r = worldRectsData.find(r => r.id === rid);
                if (r) { r.gridX = gx; r.gridY = gy; r.gridW = gW; r.gridH = gH; }
                const rNode = worldRectNodes.get(rid);
                if (rNode) rNode.setAttrs({ x: gx * GRID_SIZE, y: gy * GRID_SIZE, width: gW * GRID_SIZE, height: gH * GRID_SIZE });
            });
            if ((scaledTokens.length || scaledNpcs.length) && dynamicLayer) dynamicLayer.batchDraw();
            if ((scaledFreeDrawings.length || scaledRects.length) && drawingLayer) drawingLayer.batchDraw();
        }
        updatePlacedMapOverlay(resizeState.mapId);
        konvaStage.batchDraw();
        socket.emit('placedMap:resize', {
            id: resizeState.mapId, gridWidth: gw,
            scaledFogRects, scaledTokens, scaledNpcs, scaledFreeDrawings, scaledRects,
        });
    }
    const overlay = placedMapOverlays.get(resizeState.mapId);
    if (overlay) overlay.sizeLabel.style.display = 'none';
    resizeState = null;
    document.removeEventListener('mousemove', onResizeMove);
    document.removeEventListener('mouseup', onResizeEnd);
}

function updateSizeLabel(mapId) {
    const overlay = placedMapOverlays.get(mapId);
    const node = placedMapNodes.get(mapId);
    if (!overlay || !node) return;
    const gw = node.width() / GRID_SIZE;
    const gh = node.height() / GRID_SIZE;
    overlay.sizeLabel.textContent = `宽 ${gw.toFixed(1)} 格 × 高 ${gh.toFixed(1)} 格`;
}

function removePlacedMap(mapId) {
    if (!isDM) return;
    socket.emit('placedMap:remove', mapId);
}
