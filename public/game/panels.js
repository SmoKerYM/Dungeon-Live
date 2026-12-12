/*
 * 浮动窗口系统：悬浮展开 / 点击固定 / 拖拽 / 拉边缩放 / 按用户名记住位置（贴边锚点）。
 * 底栏「⚔️ 战斗」按钮的点击（toggleCombatFromRail）也在这里——它要先打开并固定聊天窗。
 */

// ===== 浮动窗口管理（悬浮展开 / 点击固定 / 拖拽 / 按用户名记住位置）=====
const OPEN_DELAY = 350;          // 悬浮多久才展开，避免鼠标只是路过就弹窗
const HIDE_DELAY = 300;          // 离开后的宽限，留够鼠标从按钮挪进窗口的时间
const PANEL_GAP = 12;            // 窗口之间的最小间距
const EDGE_MARGIN = 14;          // 贴边留白，与左上角身份标识的 top/left 保持一致
let savedLayout = {};            // { panelId: { x, y, w, h, pinned } }，来自服务端
// 可缩放的窗口及其尺寸上下限。字号不跟着变，只是窗口本身变大变小
const PANEL_SIZE_LIMITS = {
    'panel-chat':  { minW: 300, maxW: 760,  minH: 260, maxH: 900 },
    // 笔记是左右两栏（共享笔记 + 登场人物表），比聊天需要更宽的下限
    'panel-notes': { minW: 460, maxW: 1400, minH: 300, maxH: 1000 },  // 460 = 左 180 + 右 220 + 间距与内边距
    // 前情提要同样左右两栏（正文 70% + 人物 30%），下限 = 左 200 + 右 170 + 间距与内边距
    'panel-recap': { minW: 420, maxW: 1400, minH: 300, maxH: 1000 }
};
// 正在缩放的窗口：缩放期间 ResizeObserver 不能去「重新落位」，
// 否则拖左边/上边时它会按旧锚点把窗口拽回去，边拖边抖
let resizingPanel = null;
// 每个面板各自持有计时器：共用一个的话，悬浮第二个按钮时
// clearTimeout 会把第一个面板待执行的收起/展开一并取消掉
const openTimers = new Map();   // panelId -> timeout
const hideTimers = new Map();   // panelId -> timeout
let topZ = 50;

function panelEl(id)   { return document.getElementById(id); }
function triggerEl(id) { return document.querySelector(`[data-panel="${id}"]`); }

// 没有记录过位置时，贴着触发按钮摆放
function defaultPanelPos(panelId, panel) {
    const trigger = triggerEl(panelId);
    const tr = trigger.getBoundingClientRect();
    const pw = panel.offsetWidth, ph = panel.offsetHeight;
    if (panelId === 'panel-chat') {
        return { x: tr.left + tr.width / 2 - pw / 2, y: tr.top - ph - 12 };
    }
    // 角色卡窗口高，贴右侧栏左边、垂直居中展开
    if (panelId === 'panel-character') {
        return { x: tr.left - pw - 12, y: Math.max(16, (window.innerHeight - ph) / 2) };
    }
    // 骰子：贴右下角，留白同上
    if (panelId === 'panel-dice') {
        return { x: window.innerWidth - pw - EDGE_MARGIN, y: window.innerHeight - ph - EDGE_MARGIN };
    }
    if (trigger.closest('#right-rail')) {
        return { x: tr.left - pw - 12, y: tr.top + tr.height / 2 - ph / 2 };
    }
    // 地图列表：左边缘与身份标识对齐，底部离按钮同样的留白
    if (panelId === 'panel-maps') {
        return { x: EDGE_MARGIN, y: tr.top - ph - EDGE_MARGIN };
    }
    return { x: tr.right + 12, y: tr.top + tr.height / 2 - ph / 2 };
}

// 始终留在视口内
function clampToViewport(x, y, panel) {
    const m = 8;
    const maxX = window.innerWidth - panel.offsetWidth - m;
    const maxY = window.innerHeight - panel.offsetHeight - m;
    return { x: Math.max(m, Math.min(x, maxX)), y: Math.max(m, Math.min(y, maxY)) };
}

// --- 位置以「贴哪条边 + 到该边的距离」存储，而不是绝对像素 ---
// 浏览器缩放改变的是视口的 CSS 像素尺寸：一组绝对坐标在新比例下会落到界外，
// 被 clampToViewport 拉到边上；缩放回去之后 DOM 里已经是被夹过的值，位置就永久丢了。
// 记成「离右边 40px」这类相对量，任何缩放比例下都还原到同一个视觉位置。
function toAnchor(x, y, panel) {
    const w = panel.offsetWidth, h = panel.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    // 按窗口中心落在视口的哪一半来决定贴哪条边
    const ax = (x + w / 2) <= vw / 2 ? 'left' : 'right';
    const ay = (y + h / 2) <= vh / 2 ? 'top'  : 'bottom';
    return {
        ax, ox: Math.round(ax === 'left' ? x : vw - (x + w)),
        ay, oy: Math.round(ay === 'top'  ? y : vh - (y + h))
    };
}

function fromAnchor(a, panel) {
    const w = panel.offsetWidth, h = panel.offsetHeight;
    return {
        x: a.ax === 'right'  ? window.innerWidth  - w - a.ox : a.ox,
        y: a.ay === 'bottom' ? window.innerHeight - h - a.oy : a.oy
    };
}

function hasAnchor(a) {
    return !!a && (a.ax === 'left' || a.ax === 'right') && (a.ay === 'top' || a.ay === 'bottom')
        && Number.isFinite(a.ox) && Number.isFinite(a.oy);
}

// 取该窗口记住的位置；没有记录返回 null（交给 defaultPanelPos）
function resolveSavedPos(panelId, panel) {
    const saved = savedLayout[panelId];
    if (hasAnchor(saved)) return fromAnchor(saved, panel);
    // 旧数据只有绝对像素：按当前视口就地升级成锚点并回存，此后就跟着缩放走
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
        const a = toAnchor(saved.x, saved.y, panel);
        Object.assign(saved, a);
        socket.emit('layout:save', Object.assign({ panelId }, a));
        return { x: saved.x, y: saved.y };
    }
    return null;
}

function persistPanelPos(panelId, panel, x, y) {
    const a = toAnchor(x, y, panel);
    savedLayout[panelId] = Object.assign({}, savedLayout[panelId], a, { x: Math.round(x), y: Math.round(y) });
    socket.emit('layout:save', Object.assign({ panelId, x: Math.round(x), y: Math.round(y) }, a));
}

/**
 * 把一个尺寸夹到该窗口的上下限内，同时不允许超出视口。
 * @returns {{w: number, h: number}}
 */
function clampPanelSize(panelId, w, h) {
    const lim = PANEL_SIZE_LIMITS[panelId];
    if (!lim) return { w, h };
    // 上限还要服从 .float-panel 自己的 max-width: 92vw / max-height: 82vh，
    // 否则 style.width 写了个更大的值、实际渲染被 CSS 夹住，
    // 拖左边/上边时按写进去的值算位置，对面那条边就会跟着飘
    const maxW = Math.min(lim.maxW, Math.floor(window.innerWidth * 0.92));
    const maxH = Math.min(lim.maxH, Math.floor(window.innerHeight * 0.82));
    return {
        w: Math.round(Math.max(lim.minW, Math.min(w, maxW))),
        h: Math.round(Math.max(lim.minH, Math.min(h, maxH)))
    };
}

// 套用该窗口记住的尺寸（在 showPanel 量位置之前调用，否则位置按旧尺寸算）
function applySavedSize(panelId, panel) {
    if (!PANEL_SIZE_LIMITS[panelId]) return;
    const saved = savedLayout[panelId];
    if (!saved || !Number.isFinite(saved.w) || !Number.isFinite(saved.h)) return;
    const size = clampPanelSize(panelId, saved.w, saved.h);
    panel.style.width = size.w + 'px';
    panel.style.height = size.h + 'px';
}

function persistPanelSize(panelId, w, h) {
    const size = clampPanelSize(panelId, w, h);
    savedLayout[panelId] = Object.assign({}, savedLayout[panelId], size);
    socket.emit('layout:save', { panelId, w: size.w, h: size.h });
}

// 视口尺寸变了（缩放 / 改窗口大小 / 面板内容撑大）就按锚点重新落位。
// 关键是从 savedLayout 重新推导，而不是拿 DOM 里可能已被夹过的 offsetLeft 顺延
function relayoutPanel(panel) {
    const pos = resolveSavedPos(panel.id, panel);
    if (pos) placePanel(panel.id, pos.x, pos.y);
    else placePanel(panel.id, panel.offsetLeft, panel.offsetTop);
}

// 悬浮展开时尽量不压在已经固定显示的窗口上
function findFreeSpot(panel, preferred) {
    const blockers = [...document.querySelectorAll('.float-panel.show')]
        .filter(other => other.id !== panel.id && isPinned(other.id))
        .map(other => other.getBoundingClientRect());
    if (blockers.length === 0) return preferred;

    const w = panel.offsetWidth, h = panel.offsetHeight;
    const overlaps = (x, y) => blockers.some(b =>
        x < b.right + PANEL_GAP && x + w + PANEL_GAP > b.left &&
        y < b.bottom + PANEL_GAP && y + h + PANEL_GAP > b.top);

    if (!overlaps(preferred.x, preferred.y)) return preferred;

    // 以首选位置为中心逐圈外扩，优先往右/往下让
    const dirs = [[1,0],[0,1],[1,1],[0,-1],[1,-1],[-1,0],[-1,1],[-1,-1]];
    for (let ring = 1; ring <= 24; ring++) {
        for (const [dx, dy] of dirs) {
            const cand = clampToViewport(preferred.x + dx * ring * 40,
                                         preferred.y + dy * ring * 40, panel);
            if (!overlaps(cand.x, cand.y)) return cand;
        }
    }
    return preferred;   // 实在排不开就按原位
}

function placePanel(panelId, x, y) {
    const panel = panelEl(panelId);
    const pos = clampToViewport(x, y, panel);
    panel.style.left = pos.x + 'px';
    panel.style.top = pos.y + 'px';
    return pos;
}

function showPanel(panelId) {
    const panel = panelEl(panelId);
    if (panel.classList.contains('show')) { panel.style.zIndex = ++topZ; return; }

    panel.classList.add('show');
    panel.style.zIndex = ++topZ;

    // 位置是按尺寸算的，所以先把记住的尺寸套回去
    applySavedSize(panelId, panel);

    // 先显示再量尺寸，否则 offsetWidth 为 0
    let pos = resolveSavedPos(panelId, panel) || defaultPanelPos(panelId, panel);
    // 固定的窗口回到用户放的位置；临时展开的则避开已固定的窗口
    if (!isPinned(panelId)) pos = findFreeSpot(panel, clampToViewport(pos.x, pos.y, panel));
    placePanel(panelId, pos.x, pos.y);

    triggerEl(panelId).classList.add('open');
    if (panelId === 'panel-chat') {
        document.getElementById('chat-badge').classList.remove('show');
        // 窗口没显示时 scrollHeight 是 0，收到新消息时的自动贴底等于没生效，
        // 所以一打开还停在第一条。这里补一次，让聊天室永远从最新一条看起
        scrollChatToBottom();
    }
    if (panelId === 'panel-character') onCharacterPanelOpen();
}

function cancelOpen(panelId) {
    clearTimeout(openTimers.get(panelId));
    openTimers.delete(panelId);
}

function cancelHide(panelId) {
    clearTimeout(hideTimers.get(panelId));
    hideTimers.delete(panelId);
}

function hidePanel(panelId) {
    cancelOpen(panelId);
    panelEl(panelId).classList.remove('show');
    triggerEl(panelId).classList.remove('open');
}

function isPinned(panelId) {
    return !!(savedLayout[panelId] && savedLayout[panelId].pinned);
}

function setPinned(panelId, pinned) {
    if (isPinned(panelId) === pinned) return;
    savedLayout[panelId] = Object.assign({}, savedLayout[panelId], { pinned });
    triggerEl(panelId).classList.toggle('pinned', pinned);
    socket.emit('layout:save', { panelId, pinned });
}

function scheduleHide(panelId) {
    cancelHide(panelId);
    hideTimers.set(panelId, setTimeout(() => {
        hideTimers.delete(panelId);
        // 指针已经落在按钮或窗口上就别收（例如从按钮直接滑进紧贴的窗口）
        if (isPinned(panelId)) return;
        if (panelEl(panelId).matches(':hover') || triggerEl(panelId).matches(':hover')) return;
        hidePanel(panelId);
    }, HIDE_DELAY));
}

// 底栏「战斗」按钮（仅 DM）：战斗中 → 结束战斗，聊天窗开着关着都不动；
// 不在战斗 → 打开并固定聊天窗，再进入战斗轮
function toggleCombatFromRail() {
    if (!isDM || !window.Combat) return;
    if (Combat.isActive()) {
        socket.emit('combat:end');
        return;
    }
    showPanel('panel-chat');
    setPinned('panel-chat', true);
    socket.emit('combat:start');
}

function togglePin(panelId) {
    if (isPinned(panelId)) {
        setPinned(panelId, false);
        hidePanel(panelId);
    } else {
        showPanel(panelId);
        setPinned(panelId, true);
    }
}

// 拖拽标题栏移动窗口，松手时把位置存到服务端（按用户名）
function makeDraggable(panel) {
    const header = panel.querySelector('.float-panel-header');
    let startX = 0, startY = 0, originX = 0, originY = 0, dragging = false;

    header.addEventListener('mousedown', (e) => {
        if (e.target.closest('.float-panel-btn')) return;   // 按钮不触发拖拽
        dragging = true;
        startX = e.clientX; startY = e.clientY;
        originX = panel.offsetLeft; originY = panel.offsetTop;
        panel.style.zIndex = ++topZ;
        e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
        if (!dragging) return;
        placePanel(panel.id, originX + (e.clientX - startX), originY + (e.clientY - startY));
    });

    document.addEventListener('mouseup', () => {
        if (!dragging) return;
        dragging = false;
        persistPanelPos(panel.id, panel, panel.offsetLeft, panel.offsetTop);
    });
}

/**
 * 给窗口的四条边装上缩放把手。拖左边/上边时对面那条边不动（改尺寸同时改位置），
 * 拖右边/下边只改尺寸。尺寸受 PANEL_SIZE_LIMITS 与视口双重限制，
 * 松手后连同新位置一起存到服务端（按用户名）。
 *
 * 只改窗口尺寸，不碰任何字号——聊天内容该多大还是多大。
 */
function makeResizable(panel) {
    if (!PANEL_SIZE_LIMITS[panel.id]) return;

    ['n', 's', 'w', 'e'].forEach(dir => {
        const handle = document.createElement('div');
        handle.className = 'float-panel-resizer ' + dir;
        panel.appendChild(handle);

        handle.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();   // 别让它冒泡成「拖标题栏移动窗口」
            const rect = panel.getBoundingClientRect();
            const start = {
                x: e.clientX, y: e.clientY,
                w: rect.width, h: rect.height,
                left: rect.left, top: rect.top,
                right: rect.right, bottom: rect.bottom
            };
            resizingPanel = panel;
            panel.style.zIndex = ++topZ;
            document.body.classList.add('panel-resizing');

            const onMove = (ev) => {
                const dx = ev.clientX - start.x;
                const dy = ev.clientY - start.y;
                let w = start.w, h = start.h;
                if (dir === 'e') w = start.w + dx;
                if (dir === 'w') w = start.w - dx;
                if (dir === 's') h = start.h + dy;
                if (dir === 'n') h = start.h - dy;

                const size = clampPanelSize(panel.id, w, h);
                panel.style.width = size.w + 'px';
                panel.style.height = size.h + 'px';
                // 往左/往上拉的时候，固定的是对面那条边
                if (dir === 'w') panel.style.left = (start.right - size.w) + 'px';
                if (dir === 'n') panel.style.top = (start.bottom - size.h) + 'px';
            };

            const onUp = () => {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
                document.body.classList.remove('panel-resizing');
                resizingPanel = null;
                persistPanelSize(panel.id, panel.offsetWidth, panel.offsetHeight);
                // 尺寸变了，贴边锚点也要按新尺寸重算，否则下次还原会偏
                persistPanelPos(panel.id, panel, panel.offsetLeft, panel.offsetTop);
            };

            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
        });
    });
}

function initFloatPanels() {
    document.querySelectorAll('[data-panel]').forEach(trigger => {
        const panelId = trigger.dataset.panel;
        const panel = panelEl(panelId);
        if (!panel) return;

        // 悬浮展开，但要停留够久——鼠标只是路过不该弹窗
        trigger.addEventListener('mouseenter', () => {
            cancelHide(panelId);
            cancelOpen(panelId);
            if (panel.classList.contains('show')) return;
            openTimers.set(panelId, setTimeout(() => {
                openTimers.delete(panelId);
                showPanel(panelId);
            }, OPEN_DELAY));
        });
        trigger.addEventListener('mouseleave', () => {
            cancelOpen(panelId);
            scheduleHide(panelId);
        });

        // 点呼出按钮：固定；已固定时再点一次则取消固定并收起
        trigger.addEventListener('click', () => {
            cancelOpen(panelId);
            togglePin(panelId);
        });

        panel.addEventListener('mouseenter', () => cancelHide(panelId));
        panel.addEventListener('mouseleave', () => scheduleHide(panelId));

        // 跟窗口里的内容产生交互（点击、拖拽、聚焦输入框）即视为想留住它
        panel.addEventListener('mousedown', (e) => {
            if (e.target.closest('.close-btn')) return;
            setPinned(panelId, true);
        });
        panel.addEventListener('focusin', () => setPinned(panelId, true));

        panel.querySelector('.close-btn').addEventListener('click', () => {
            setPinned(panelId, false);
            hidePanel(panelId);
        });

        makeDraggable(panel);
        makeResizable(panel);

        // 内容撑大窗口后（比如载入角色卡）按锚点重新落位。
        // 用户正拖着边框改大小时不能掺和，那是他自己在定位置
        new ResizeObserver(() => {
            if (resizingPanel === panel) return;
            if (panel.classList.contains('show')) relayoutPanel(panel);
        }).observe(panel);
    });
}

// 登录后套用该用户上次的窗口布局
function applySavedLayout(layout) {
    savedLayout = layout && typeof layout === 'object' ? layout : {};
    Object.keys(savedLayout).forEach(panelId => {
        const panel = panelEl(panelId);
        const trigger = triggerEl(panelId);
        if (!panel || !trigger) return;
        if (savedLayout[panelId].pinned) {
            trigger.classList.add('pinned');
            showPanel(panelId);
        }
    });
}

// 视口变化（含浏览器缩放，缩放同样会触发 resize）后按锚点重新落位
window.addEventListener('resize', () => {
    document.querySelectorAll('.float-panel.show').forEach(relayoutPanel);
});
