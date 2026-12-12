/*
 * DM 工具条：当前工具（移动 / 画笔 / 矩形 / 橡皮 / 迷雾）、画笔与矩形颜色、弹出色板，
 * 以及「玩家」「NPC」面板里放棋子 / NPC 的按钮和 DM 提示条。
 */

let currentTool = 'move';
let penColor = '#cc0000';     // 画笔当前颜色
let rectColor = '#cc0000';    // 矩形当前颜色
let penCustomColor = '#cc0000';  // 画笔自定义色槽
let rectCustomColor = '#cc0000'; // 矩形自定义色槽

// --- 工具切换 ---
function setTool(tool) {
    if (!isDM && (tool === 'draw' || tool === 'erase' || tool === 'rect' || tool === 'fog')) return;
    closeToolbarPopout();
    currentTool = tool;
    document.querySelectorAll('.dm-tool-btn').forEach(b => b.classList.remove('active'));
    document.getElementById(toolButtonId(tool))?.classList.add('active');
    if (tool === 'draw' || tool === 'rect' || tool === 'erase') openToolbarPopout(tool);
    if (konvaStage) {
        konvaStage.draggable(tool === 'move');
        const konvaCursor = tool === 'move' ? 'grab' : (tool === 'erase' ? 'default' : 'crosshair');
        konvaStage.container().style.cursor = konvaCursor;
        updateNodeListening();
    }
}

// 工具条弹出面板：颜色选择器（画笔/矩形）或批量清除按钮（橡皮）
const PRESET_COLORS = [
    { color: '#000000', border: false },
    { color: '#ffffff', border: true },
    { color: '#cc0000', border: false },
    { color: '#22c55e', border: false },
];

function openToolbarPopout(tool) {
    if (!isDM) return;
    const popout = document.getElementById('dm-toolbar-popout');
    if (!popout) return;
    popout.innerHTML = '';

    if (tool === 'draw' || tool === 'rect') {
        const currentColor = tool === 'draw' ? penColor : rectColor;
        const currentCustom = tool === 'draw' ? penCustomColor : rectCustomColor;
        const isCustomActive = !PRESET_COLORS.find(p => p.color === currentColor);

        PRESET_COLORS.forEach(({ color, border }) => {
            const swatch = document.createElement('div');
            swatch.className = 'toolbar-color-swatch' + (color === currentColor ? ' selected' : '');
            swatch.style.background = color;
            swatch.dataset.color = color;
            if (border) swatch.style.outline = '1px solid #999';
            swatch.onclick = () => {
                if (tool === 'draw') penColor = color;
                else rectColor = color;
                socket.emit('uiPrefs:save', tool === 'draw' ? { penColor: color } : { rectColor: color });
                refreshSwatchHighlight(color);
            };
            popout.appendChild(swatch);
        });

        const divider = document.createElement('div');
        divider.style.cssText = 'width:1px;height:20px;background:rgba(255,255,255,0.25);margin:0 2px;flex-shrink:0;';
        popout.appendChild(divider);

        const customInput = document.createElement('input');
        customInput.type = 'color';
        customInput.className = 'toolbar-color-custom' + (isCustomActive ? ' selected' : '');
        customInput.value = currentCustom;
        customInput.addEventListener('input', (e) => {
            const c = e.target.value;
            if (tool === 'draw') { penColor = c; penCustomColor = c; }
            else { rectColor = c; rectCustomColor = c; }
            socket.emit('uiPrefs:save', tool === 'draw' ? { penColor: c } : { rectColor: c });
            refreshSwatchHighlight(c);
        });
        popout.appendChild(customInput);

    } else if (tool === 'erase') {
        [
            { label: '清除所有笔迹', fn: () => clearCanvas() },
            { label: '清除所有玩家', fn: () => clearAllTokens() },
            { label: '清除所有NPC',  fn: () => clearAllNPCs() },
        ].forEach(({ label, fn }) => {
            const btn = document.createElement('sl-button');
            btn.setAttribute('size', 'small');
            btn.setAttribute('variant', 'default');
            btn.textContent = label;
            btn.onclick = fn;
            popout.appendChild(btn);
        });
    }

    positionPopout(tool);
    popout.style.display = 'flex';
    suppressTooltipFor(toolButtonId(tool));
}

// 工具名与按钮 id 并非一一对应（draw->btn-pen、erase->btn-eraser），统一在这里换算
function toolButtonId(tool) {
    return tool === 'draw' ? 'btn-pen' : tool === 'erase' ? 'btn-eraser' : 'btn-' + tool;
}

// 只压掉「菜单正开着的那个工具」自己的名字气泡——它的位置已经被菜单占了。
// 其他工具照常提示，哪怕压在色板上：知道悬浮的是什么工具更重要。
// 传 null 表示恢复全部。
function suppressTooltipFor(btnId) {
    document.querySelectorAll('#dm-toolbar sl-tooltip').forEach(tip => {
        const own = tip.querySelector('sl-icon-button');
        const hit = btnId && own && own.id === btnId;
        if (hit) tip.open = false;   // 已经弹出来的先收掉
        tip.disabled = !!hit;
    });
}

function closeToolbarPopout() {
    const popout = document.getElementById('dm-toolbar-popout');
    if (popout) { popout.style.display = 'none'; popout.innerHTML = ''; }
    suppressTooltipFor(null);
}

function positionPopout(tool) {
    const btn = document.getElementById(toolButtonId(tool));
    const popout = document.getElementById('dm-toolbar-popout');
    if (!btn || !popout) return;
    // 工具条在屏幕底部，弹出面板向上展开并水平居中于按钮。
    // 面板与 tooltip 共用这条带，靠 setToolbarTooltipsEnabled 保证二者互斥
    const btnRect = btn.getBoundingClientRect();
    popout.style.visibility = 'hidden';
    popout.style.display = 'flex';
    const pw = popout.offsetWidth, ph = popout.offsetHeight;
    popout.style.display = '';
    popout.style.visibility = '';
    const left = Math.max(8, Math.min(btnRect.left + btnRect.width / 2 - pw / 2,
                                      window.innerWidth - pw - 8));
    popout.style.top = (btnRect.top - ph - 8) + 'px';
    popout.style.left = left + 'px';
}

function refreshSwatchHighlight(activeColor) {
    const popout = document.getElementById('dm-toolbar-popout');
    if (!popout) return;
    const presetColors = PRESET_COLORS.map(p => p.color);
    popout.querySelectorAll('.toolbar-color-swatch').forEach(sw => {
        sw.classList.toggle('selected', sw.dataset.color === activeColor);
    });
    const customInput = popout.querySelector('.toolbar-color-custom');
    if (customInput) {
        customInput.classList.toggle('selected', !presetColors.includes(activeColor));
    }
}

// 根据当前工具更新所有 Konva 节点的 listening/draggable 状态
// 画笔/矩形工具：禁用棋子/地图的事件，使点击穿透到 stage；橡皮工具：启用笔画节点的点击
function updateNodeListening() {
    if (!konvaStage) return;
    const isErase = currentTool === 'erase';
    const isMove = currentTool === 'move';

    // 已放置地图：仅 DM + 移动工具时可选中/拖动
    placedMapNodes.forEach((node, id) => {
        const placed = placedMapsData.find(p => p.id === id);
        const canInteract = isDM && isMove;
        node.listening(canInteract);
        node.draggable(canInteract && !!placed && !placed.isLocked);
    });
    // 棋子：移动工具时基于角色权限可拖动
    worldTokenNodes.forEach((node, color) => {
        const canDrag = isMove && (isDM || color === userColor);
        node.listening(canDrag);
        node.draggable(canDrag);
    });
    // NPC：DM + 移动工具时可拖动
    worldNpcNodes.forEach(node => {
        node.listening(isMove && isDM);
        node.draggable(isMove && isDM);
    });
    // 笔画/矩形节点：橡皮工具时可交互（点击删除 + 悬停高亮）
    worldDrawingNodes.forEach(node => node.listening(isErase));
    worldRectNodes.forEach(node => node.listening(isErase));
    konvaStage.batchDraw();
}

function clearCanvas() {
    if (!isDM) return;
    clearWorldDrawings();
}

// --- 棋子（Konva.Circle） ---
// 玩家颜色 -> 十六进制（与侧边栏按钮颜色保持一致）
const colorMap = {
    orange: '#e67e22',
    yellow: '#f1c40f',
    green: '#27ae60',
    blue: '#3498db',
    purple: '#9b59b6',
    black: '#2c3e50'
};

// 点击侧边栏玩家按钮 → 在世界视图中央生成棋子
function spawnToken(color) {
    if (!isDM && userColor !== color) return;
    if (!konvaStage) initKonvaWorld();
    if (!konvaStage) return;
    const s = konvaStage.scaleX();
    const gx = Math.round((konvaStage.width() / 2 - konvaStage.x()) / s / GRID_SIZE);
    const gy = Math.round((konvaStage.height() / 2 - konvaStage.y()) / s / GRID_SIZE);
    socket.emit('token:spawn', { color, gridX: gx, gridY: gy });
}

function clearAllTokens() {
    if (!isDM) return;
    socket.emit('token:clearAll');
}

// --- NPC（Konva.Circle） ---
let npcCounter = 0;

// 点击色块 → 在世界视图中央生成对应颜色的 NPC
function spawnNPCWithColor(color) {
    if (!isDM) return;
    if (!konvaStage) initKonvaWorld();
    if (!konvaStage) return;
    const id = 'npc_' + Date.now() + '_' + (npcCounter++);
    const s = konvaStage.scaleX();
    const gx = Math.round((konvaStage.width() / 2 - konvaStage.x()) / s / GRID_SIZE);
    const gy = Math.round((konvaStage.height() / 2 - konvaStage.y()) / s / GRID_SIZE);
    socket.emit('npc:spawn', { id, gridX: gx, gridY: gy, color });
}

function clearAllNPCs() {
    if (!isDM) return;
    socket.emit('npc:clearAll');
}

// --- DM Toast 通知系统 ---
let toastTimeout = null;
function showDmToast(message, isError = false) {
    if (!isDM) return;  // 仅 DM 可见

    const toast = document.getElementById('dm-toast');
    // 清除之前的定时器
    if (toastTimeout) {
        clearTimeout(toastTimeout);
    }

    toast.textContent = message;
    toast.className = 'dm-only show' + (isError ? ' error' : '');

    // 2.0 秒后自动消失
    toastTimeout = setTimeout(() => {
        toast.classList.remove('show');
    }, 2000);
}
