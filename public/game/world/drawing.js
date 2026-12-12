/*
 * DM 画笔 / 矩形 / 橡皮 / 迷雾的绘制与渲染、被地图包住的对象（isBound 联动）、Ctrl+Z / Ctrl+Shift+Z 撤销重做。
 */

// ===== 笔画 / 矩形渲染 =====

// 纯渲染函数：只创建 Konva 节点，不修改数据数组（避免 renderPendingWorldObjects 重复 push）
// hitStrokeWidth 放大命中区域，使橡皮拖擦时更容易触碰到线条
function renderWorldFreeStroke(data) {
    if (worldDrawingNodes.has(data.id)) return;
    const line = new Konva.Line({
        points: data.points,
        stroke: data.color,
        strokeWidth: data.strokeWidth,
        lineCap: 'round',
        lineJoin: 'round',
        listening: false,
        hitStrokeWidth: 20,
    });
    drawingLayer.add(line);
    worldDrawingNodes.set(data.id, line);
    drawingLayer.batchDraw();
}

function renderWorldRect(data) {
    if (worldRectNodes.has(data.id)) return;
    const rect = new Konva.Rect({
        x: data.gridX * GRID_SIZE,
        y: data.gridY * GRID_SIZE,
        width: data.gridW * GRID_SIZE,
        height: data.gridH * GRID_SIZE,
        stroke: data.color,
        strokeWidth: data.strokeWidth,
        fill: 'transparent',
        listening: false,
    });
    drawingLayer.add(rect);
    worldRectNodes.set(data.id, rect);
    drawingLayer.batchDraw();
}

// 橡皮拖擦：在 drawingLayer 中做命中检测，将触碰到的笔画/矩形立即删除
function eraseAtPointer() {
    if (!drawingLayer) return;
    const pointer = konvaStage.getPointerPosition();
    if (!pointer) return;
    const hit = drawingLayer.getIntersection(pointer);
    if (!hit) return;

    let erasedId = null;
    worldDrawingNodes.forEach((node, id) => { if (node === hit && !erasedId) erasedId = id; });
    worldRectNodes.forEach((node, id) => { if (node === hit && !erasedId) erasedId = id; });
    if (!erasedId) return;

    // 乐观删除（立即销毁节点，再通知服务端）
    const dIdx = worldDrawingsData.findIndex(d => d.id === erasedId);
    if (dIdx !== -1) worldDrawingsData.splice(dIdx, 1);
    const dNode = worldDrawingNodes.get(erasedId);
    if (dNode) { dNode.destroy(); worldDrawingNodes.delete(erasedId); }
    const rIdx = worldRectsData.findIndex(r => r.id === erasedId);
    if (rIdx !== -1) worldRectsData.splice(rIdx, 1);
    const rNode = worldRectNodes.get(erasedId);
    if (rNode) { rNode.destroy(); worldRectNodes.delete(erasedId); }
    drawingLayer.batchDraw();
    socket.emit('draw:remove', erasedId);
}

function clearWorldDrawings() {
    if (!isDM) return;
    worldDrawingsData.length = 0;
    worldRectsData.length = 0;
    worldDrawingNodes.forEach(node => node.destroy());
    worldDrawingNodes.clear();
    worldRectNodes.forEach(node => node.destroy());
    worldRectNodes.clear();
    liveStrokeNodes.forEach(node => node.destroy());
    liveStrokeNodes.clear();
    if (drawingLayer) drawingLayer.batchDraw();
    socket.emit('draw:clearAll');
}

// 世界绘图事件处理（由 initKonvaWorld 注册，全局函数方便 window mouseup 引用）
function onStageDrawMouseDown(e) {
    if (!isDM) return;
    if (currentTool === 'erase') { isErasing = true; eraseAtPointer(); return; }
    if (currentTool !== 'draw' && currentTool !== 'rect' && currentTool !== 'fog') return;
    // updateNodeListening 已禁用棋子/地图节点的事件，点击会穿透到 stage，无需检查 e.target
    const pos = getMousePosInWorld();
    if (!pos) return;

    if (currentTool === 'fog') {
        // 若点击到已有迷雾节点则不开始绘制（保留 dblclick 删除功能）
        if (e.target !== konvaStage) return;
        isKonvaFog = true;
        konvaFogStartPos = { x: pos.x, y: pos.y };
        konvaTempFog = new Konva.Rect({
            x: pos.x, y: pos.y,
            width: 0, height: 0,
            fill: 'rgba(30,30,50,0.5)',
            strokeEnabled: false,
            listening: false,
        });
        fogLayer.add(konvaTempFog);
        fogLayer.batchDraw();
        return;
    }

    if (currentTool === 'draw') {
        isKonvaDrawing = true;
        currentStrokeId = genDrawId('dw');
        lastLiveEmit = 0;
        konvaDrawPoints = [pos.x, pos.y];
        konvaTempLine = new Konva.Line({
            points: konvaDrawPoints,
            stroke: penColor,
            strokeWidth: 3,
            lineCap: 'round',
            lineJoin: 'round',
            listening: false,
        });
        drawingLayer.add(konvaTempLine);
        drawingLayer.batchDraw();
    } else if (currentTool === 'rect') {
        const startGrid = { gx: pos.x / GRID_SIZE, gy: pos.y / GRID_SIZE };
        isKonvaRect = true;
        konvaRectStartGrid = startGrid;
        konvaTempRect = new Konva.Rect({
            x: startGrid.gx * GRID_SIZE, y: startGrid.gy * GRID_SIZE,
            width: 0, height: 0,
            stroke: rectColor,
            strokeWidth: 3,
            fill: 'transparent',
            listening: false,
        });
        drawingLayer.add(konvaTempRect);
        drawingLayer.batchDraw();
    }
}

function onStageDrawMouseMove(e) {
    if (!isDM) return;
    if (isErasing) { eraseAtPointer(); return; }
    const pos = getMousePosInWorld();
    if (!pos) return;

    if (isKonvaFog && konvaTempFog && konvaFogStartPos) {
        const x1 = Math.min(konvaFogStartPos.x, pos.x);
        const y1 = Math.min(konvaFogStartPos.y, pos.y);
        konvaTempFog.setAttrs({
            x: x1, y: y1,
            width: Math.abs(pos.x - konvaFogStartPos.x),
            height: Math.abs(pos.y - konvaFogStartPos.y),
        });
        fogLayer.batchDraw();
        return;
    }

    if (isKonvaDrawing && konvaTempLine) {
        konvaDrawPoints.push(pos.x, pos.y);
        konvaTempLine.points(konvaDrawPoints);
        drawingLayer.batchDraw();
        // 实时广播给其他人（50ms 节流）
        const now = Date.now();
        if (now - lastLiveEmit >= 50) {
            socket.emit('draw:liveStroke', {
                id: currentStrokeId,
                points: konvaDrawPoints.slice(),
                color: penColor,
                strokeWidth: 3,
            });
            lastLiveEmit = now;
        }
    } else if (isKonvaRect && konvaTempRect && konvaRectStartGrid) {
        const curGrid = { gx: pos.x / GRID_SIZE, gy: pos.y / GRID_SIZE };
        const x1 = Math.min(konvaRectStartGrid.gx, curGrid.gx);
        const y1 = Math.min(konvaRectStartGrid.gy, curGrid.gy);
        const x2 = Math.max(konvaRectStartGrid.gx, curGrid.gx);
        const y2 = Math.max(konvaRectStartGrid.gy, curGrid.gy);
        konvaTempRect.setAttrs({
            x: x1 * GRID_SIZE, y: y1 * GRID_SIZE,
            width: (x2 - x1) * GRID_SIZE,
            height: (y2 - y1) * GRID_SIZE,
        });
        drawingLayer.batchDraw();
    }
}

function finalizeWorldDraw() {
    if (isErasing) { isErasing = false; return; }

    if (isKonvaFog && konvaTempFog) {
        const x = konvaTempFog.x();
        const y = konvaTempFog.y();
        const w = konvaTempFog.width();
        const h = konvaTempFog.height();
        konvaTempFog.destroy();
        if (fogLayer) fogLayer.batchDraw();
        konvaTempFog = null;
        konvaFogStartPos = null;
        isKonvaFog = false;
        if (w >= 5 && h >= 5) {
            socket.emit('fog:add', { x, y, w, h });
        }
        return;
    }
    if (isKonvaDrawing && konvaTempLine) {
        if (konvaDrawPoints.length >= 4) {
            const data = {
                id: currentStrokeId,
                points: konvaDrawPoints.slice(),
                color: penColor,
                strokeWidth: 3,
            };
            // 乐观渲染：konvaTempLine 已在 drawingLayer，直接注册 id
            worldDrawingNodes.set(data.id, konvaTempLine);
            worldDrawingsData.push(data);
            drawingLayer.batchDraw();
            socket.emit('draw:freeStroke', data);
        } else {
            konvaTempLine.destroy();
            drawingLayer.batchDraw();
        }
        konvaTempLine = null;
        konvaDrawPoints = [];
        currentStrokeId = null;
        isKonvaDrawing = false;
    }

    if (isKonvaRect && konvaTempRect && konvaRectStartGrid) {
        const pos = getMousePosInWorld();
        const endGrid = pos
            ? { gx: pos.x / GRID_SIZE, gy: pos.y / GRID_SIZE }
            : konvaRectStartGrid;
        const x1 = Math.min(konvaRectStartGrid.gx, endGrid.gx);
        const y1 = Math.min(konvaRectStartGrid.gy, endGrid.gy);
        const gridW = Math.max(konvaRectStartGrid.gx, endGrid.gx) - x1;
        const gridH = Math.max(konvaRectStartGrid.gy, endGrid.gy) - y1;

        if (gridW > 0 && gridH > 0) {
            const id = genDrawId('dr');
            const data = { id, gridX: x1, gridY: y1, gridW, gridH, color: rectColor, strokeWidth: 3 };
            // konvaTempRect 已在 drawingLayer，直接注册
            worldRectNodes.set(id, konvaTempRect);
            worldRectsData.push(data);
            drawingLayer.batchDraw();
            socket.emit('draw:rect', data);
        } else {
            konvaTempRect.destroy();
            drawingLayer.batchDraw();
        }
        konvaTempRect = null;
        konvaRectStartGrid = null;
        isKonvaRect = false;
    }
}

// ===== 迷雾渲染 =====

function createFogPattern() {
    const size = 64;
    const cellSize = 8;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const colors = ['#1a1a2e', '#16213e', '#0f3460', '#1a1a2e'];
    for (let row = 0; row < size / cellSize; row++) {
        for (let col = 0; col < size / cellSize; col++) {
            ctx.fillStyle = colors[(row + col) % colors.length];
            ctx.fillRect(col * cellSize, row * cellSize, cellSize, cellSize);
        }
    }
    return canvas;
}

function renderWorldFog(fogRect) {
    if (worldFogNodes.has(fogRect.id)) return;
    if (!fogPatternCanvas) fogPatternCanvas = createFogPattern();
    const rectConfig = {
        x: fogRect.x, y: fogRect.y,
        width: fogRect.w, height: fogRect.h,
        strokeEnabled: false,
        listening: isDM,
    };
    if (isDM) {
        rectConfig.fill = 'rgba(180,180,180,1)';
        rectConfig.opacity = 0.7;
    } else {
        rectConfig.fillPatternImage = fogPatternCanvas;
        rectConfig.fillPatternRepeat = 'repeat';
        rectConfig.opacity = 0.99;
    }
    const rect = new Konva.Rect(rectConfig);
    if (isDM) {
        rect.on('dblclick dbltap', () => {
            socket.emit('fog:remove', fogRect.id);
        });
    }
    fogLayer.add(rect);
    worldFogNodes.set(fogRect.id, rect);
    fogLayer.batchDraw();
}

// 返回被指定地图"包裹"的迷雾遮罩列表（至少一个顶点在地图边界内）
// 使用操作前的旧坐标调用，然后再更新 placed 坐标
function getFogRectsWrappedByMap(placed) {
    const asset = mapAssetCache[placed.assetId];
    if (!asset) return [];
    const ratio = asset.originalHeight / asset.originalWidth;
    const mapX1 = placed.gridX * GRID_SIZE;
    const mapY1 = placed.gridY * GRID_SIZE;
    const mapX2 = (placed.gridX + placed.gridWidth) * GRID_SIZE;
    const mapY2 = (placed.gridY + placed.gridWidth * ratio) * GRID_SIZE;
    return worldFogData.filter(f => {
        const corners = [
            [f.x, f.y], [f.x + f.w, f.y],
            [f.x, f.y + f.h], [f.x + f.w, f.y + f.h],
        ];
        return corners.some(([cx, cy]) =>
            cx >= mapX1 && cx <= mapX2 && cy >= mapY1 && cy <= mapY2
        );
    });
}

// 返回被指定地图"包裹"的四类对象（用于 isBound 联动）
// 必须在地图坐标更新前调用，以旧坐标为准
function getWrappedObjects(placed) {
    const asset = mapAssetCache[placed.assetId];
    if (!asset) return { tokens: [], npcs: [], freeDrawings: [], rects: [] };
    const ratio = asset.originalHeight / asset.originalWidth;
    const mapGX1 = placed.gridX;
    const mapGY1 = placed.gridY;
    const mapGX2 = placed.gridX + placed.gridWidth;
    const mapGY2 = placed.gridY + placed.gridWidth * ratio;
    const mapPX1 = mapGX1 * GRID_SIZE;
    const mapPY1 = mapGY1 * GRID_SIZE;
    const mapPX2 = mapGX2 * GRID_SIZE;
    const mapPY2 = mapGY2 * GRID_SIZE;
    const inGrid = (cx, cy) => cx >= mapGX1 && cx <= mapGX2 && cy >= mapGY1 && cy <= mapGY2;
    const inPx = (px, py) => px >= mapPX1 && px <= mapPX2 && py >= mapPY1 && py <= mapPY2;

    const tokens = worldTokensData.filter(t => inGrid(t.gridX + 0.5, t.gridY + 0.5));
    const npcs = worldNpcsData.filter(n => inGrid(n.gridX + 0.5, n.gridY + 0.5));
    const freeDrawings = worldDrawingsData.filter(d => {
        const pts = d.points;
        for (let i = 0; i + 1 < pts.length; i += 2) {
            if (inPx(pts[i], pts[i + 1])) return true;
        }
        return false;
    });
    const rects = worldRectsData.filter(r => {
        const corners = [
            [r.gridX, r.gridY], [r.gridX + r.gridW, r.gridY],
            [r.gridX, r.gridY + r.gridH], [r.gridX + r.gridW, r.gridY + r.gridH],
        ];
        return corners.some(([cx, cy]) => inGrid(cx, cy));
    });
    return { tokens, npcs, freeDrawings, rects };
}

// 开启世界视图时一次性渲染所有待渲染的世界对象
function renderPendingWorldObjects() {
    renderPendingPlacedMaps();
    worldTokensData.forEach(t => {
        if (!worldTokenNodes.has(t.color)) renderWorldToken(t);
    });
    worldNpcsData.forEach(n => {
        if (!worldNpcNodes.has(n.id)) renderWorldNpc(n);
    });
    worldDrawingsData.forEach(d => {
        if (!worldDrawingNodes.has(d.id)) renderWorldFreeStroke(d);
    });
    worldRectsData.forEach(r => {
        if (!worldRectNodes.has(r.id)) renderWorldRect(r);
    });
    worldFogData.forEach(f => {
        if (!worldFogNodes.has(f.id)) renderWorldFog(f);
    });
}

// 鼠标在 stage 外松开时也能正常结束绘制（window 级兜底）
window.addEventListener('mouseup', finalizeWorldDraw);

function emitWorldUndo() { if (isDM) socket.emit('history:undo'); }
function emitWorldRedo() { if (isDM) socket.emit('history:redo'); }

// Ctrl/Cmd+Z 撤销，Ctrl/Cmd+Shift+Z 重做（仅 DM）
window.addEventListener('keydown', (e) => {
    if (!isDM) return;
    if (!(e.ctrlKey || e.metaKey) || e.key !== 'z' && e.key !== 'Z') return;
    e.preventDefault();
    if (e.shiftKey) {
        socket.emit('history:redo');
    } else {
        socket.emit('history:undo');
    }
});
