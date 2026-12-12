/*
 * 棋子与 NPC 的 Konva 渲染、拖动吸附，以及悬停时的血量 / 名字提示。
 */

// ===== 棋子 / NPC 渲染 =====

function initHpTooltip() {
    if (hpTooltip) return;
    const tag = new Konva.Tag({ fill: 'rgba(0,0,0,0.78)', cornerRadius: 4, pointerEnabled: false });
    const text = new Konva.Text({
        text: '', fill: 'white', fontSize: 12, padding: 5,
        fontFamily: 'Segoe UI, sans-serif',
    });
    hpTooltip = new Konva.Label({ x: 0, y: 0, visible: false, listening: false });
    hpTooltip.add(tag);
    hpTooltip.add(text);
    drawingLayer.add(hpTooltip); // HP tooltip 需在最顶层（drawingLayer）以免被笔画遮挡
}

function getTokenHP(color) {
    const curEl = document.getElementById(`hp-cur-${color}`);
    const maxEl = document.getElementById(`hp-max-${color}`);
    if (!curEl || !maxEl) return null;
    const cur = curEl.textContent;
    const max = maxEl.textContent;
    if (cur === '_' || max === '_') return null;
    return { cur, max };
}

function showTokenTooltip(color, circle) {
    const hp = getTokenHP(color);
    if (!hp || !hpTooltip) return;
    const textNode = hpTooltip.getText();
    textNode.text(`❤️ ${hp.cur} / ${hp.max}`);
    const tw = textNode.width();
    hpTooltip.position({
        x: circle.x() - tw / 2,
        y: circle.y() + TOKEN_RADIUS + 6,
    });
    hpTooltip.visible(true);
    hpTooltip.moveToTop();
    drawingLayer.batchDraw();
}

function hideTokenTooltip() {
    if (!hpTooltip) return;
    hpTooltip.visible(false);
    drawingLayer.batchDraw();
}

function initNameTooltip() {
    if (nameTooltip) return;
    const tag = new Konva.Tag({ fill: 'rgba(0,0,0,0.78)', cornerRadius: 4, pointerEnabled: false });
    const text = new Konva.Text({
        text: '', fill: 'white', fontSize: 12, padding: 5,
        fontFamily: 'Segoe UI, sans-serif',
    });
    nameTooltip = new Konva.Label({ x: 0, y: 0, visible: false, listening: false });
    nameTooltip.add(tag);
    nameTooltip.add(text);
    drawingLayer.add(nameTooltip);
}

function getTokenPlayerName(color) {
    const el = document.getElementById(`name-${color}`);
    if (!el) return null;
    return el.textContent.replace('（这是我）', '').trim() || null;
}

function showNameTooltip(color, circle) {
    const name = getTokenPlayerName(color);
    if (!name || !nameTooltip) return;
    const textNode = nameTooltip.getText();
    textNode.text(name);
    const tw = textNode.width();
    const lh = nameTooltip.height();
    nameTooltip.position({
        x: circle.x() - tw / 2,
        y: circle.y() - TOKEN_RADIUS - lh - 6,
    });
    nameTooltip.visible(true);
    nameTooltip.moveToTop();
    drawingLayer.batchDraw();
}

function hideNameTooltip() {
    if (!nameTooltip) return;
    nameTooltip.visible(false);
    drawingLayer.batchDraw();
}

function renderWorldToken(tokenData) {
    // 移除已有同色节点
    const existing = worldTokenNodes.get(tokenData.color);
    if (existing) { existing.destroy(); worldTokenNodes.delete(tokenData.color); }

    const cx = (tokenData.gridX + 0.5) * GRID_SIZE;
    const cy = (tokenData.gridY + 0.5) * GRID_SIZE;
    const fill = colorMap[tokenData.color] || tokenData.color;
    const canDrag = isDM || (userColor === tokenData.color);

    const circle = new Konva.Circle({
        x: cx, y: cy,
        radius: TOKEN_RADIUS,
        fill,
        stroke: 'rgba(0,0,0,0.55)',
        strokeWidth: 2.5,
        shadowColor: 'black',
        shadowBlur: 6,
        shadowOpacity: 0.5,
        draggable: canDrag,
        listening: true,
    });

    if (canDrag) {
        // 开始拖动时立即显示 tooltip（hover 可能被 dragstart 打断）
        circle.on('dragstart', () => {
            showTokenTooltip(tokenData.color, circle);
            showNameTooltip(tokenData.color, circle);
        });
        // 拖动过程中两个 tooltip 同步跟随
        circle.on('dragmove', () => {
            if (hpTooltip && hpTooltip.visible()) {
                const tw = hpTooltip.getText().width();
                hpTooltip.position({
                    x: circle.x() - tw / 2,
                    y: circle.y() + TOKEN_RADIUS + 6,
                });
            }
            if (nameTooltip && nameTooltip.visible()) {
                const tw = nameTooltip.getText().width();
                const lh = nameTooltip.height();
                nameTooltip.position({
                    x: circle.x() - tw / 2,
                    y: circle.y() - TOKEN_RADIUS - lh - 6,
                });
            }
            dynamicLayer.batchDraw();
            drawingLayer.batchDraw();
        });
        circle.on('dragend', () => {
            hideTokenTooltip();
            hideNameTooltip();
            const gx = Math.round((circle.x() - GRID_SIZE / 2) / GRID_SIZE);
            const gy = Math.round((circle.y() - GRID_SIZE / 2) / GRID_SIZE);
            circle.position({ x: (gx + 0.5) * GRID_SIZE, y: (gy + 0.5) * GRID_SIZE });
            dynamicLayer.batchDraw();
            socket.emit('token:move', { color: tokenData.color, gridX: gx, gridY: gy });
        });
    }

    circle.on('mouseenter', () => {
        showTokenTooltip(tokenData.color, circle);
        showNameTooltip(tokenData.color, circle);
    });
    // 拖动时不触发 mouseleave 隐藏（isDragging() 为 true 时跳过）
    circle.on('mouseleave', () => {
        if (!circle.isDragging()) {
            hideTokenTooltip();
            hideNameTooltip();
        }
    });

    dynamicLayer.add(circle);
    worldTokenNodes.set(tokenData.color, circle);
    dynamicLayer.batchDraw();
}

function renderWorldNpc(npcData) {
    const existing = worldNpcNodes.get(npcData.id);
    if (existing) { existing.destroy(); worldNpcNodes.delete(npcData.id); }

    const cx = (npcData.gridX + 0.5) * GRID_SIZE;
    const cy = (npcData.gridY + 0.5) * GRID_SIZE;
    const size = TOKEN_RADIUS * 2; // 与玩家棋子直径相同

    // NPC 用圆角矩形 + "NPC" 标签，以 Group 承载，方便统一定位
    const group = new Konva.Group({
        x: cx, y: cy,
        draggable: isDM,
        listening: isDM,
    });

    const rect = new Konva.Rect({
        x: -size / 2, y: -size / 2,
        width: size, height: size,
        cornerRadius: Math.round(size * 0.2),
        fill: npcData.color || '#7f8c8d',
        stroke: 'rgba(0,0,0,0.55)',
        strokeWidth: 2.5,
        shadowColor: 'black',
        shadowBlur: 6,
        shadowOpacity: 0.5,
    });

    const label = new Konva.Text({
        x: -size / 2, y: -size / 2,
        width: size, height: size,
        text: 'NPC',
        fontSize: Math.round(size * 0.28),
        fontFamily: 'Segoe UI, sans-serif',
        fontStyle: 'bold',
        fill: 'rgba(255,255,255,0.92)',
        align: 'center',
        verticalAlign: 'middle',
        listening: false,
    });

    group.add(rect);
    group.add(label);

    if (isDM) {
        group.on('dragend', () => {
            const gx = Math.round((group.x() - GRID_SIZE / 2) / GRID_SIZE);
            const gy = Math.round((group.y() - GRID_SIZE / 2) / GRID_SIZE);
            group.position({ x: (gx + 0.5) * GRID_SIZE, y: (gy + 0.5) * GRID_SIZE });
            dynamicLayer.batchDraw();
            socket.emit('npc:move', { id: npcData.id, gridX: gx, gridY: gy });
        });
        // 双击删除
        group.on('dblclick dbltap', () => {
            socket.emit('npc:remove', npcData.id);
        });
    }

    dynamicLayer.add(group);
    worldNpcNodes.set(npcData.id, group);
    dynamicLayer.batchDraw();
}
