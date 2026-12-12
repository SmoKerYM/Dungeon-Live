/*
 * Konva 网格世界的地基：常量、图层、所有地图对象的本地镜像状态、舞台初始化、
 * 滚轮 / 双指缩放平移、网格绘制、世界坐标与格子坐标换算。
 */

// ===== Konva 网格世界：常量与图层 =====
const GRID_SIZE = 50;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 5;
const ZOOM_STEP = 1.05;

const worldContainer = document.getElementById('world-container');
const placedMapOverlaysEl = document.getElementById('placed-map-overlays');

let konvaStage = null;
let gridLayer = null;
let staticLayer = null;   // 放置地图（最底层）
let fogLayer = null;      // 迷雾遮罩（gridLayer 之上，棋子之下）
let dynamicLayer = null;  // 棋子 + NPC（中间层）
let drawingLayer = null;  // 笔画/矩形 + 实时预览 + HP tooltip（顶层）

// ===== 地图的状态（镜像服务端 world.placedMaps） =====
const mapAssetCache = {};       // assetId -> { base64, originalWidth, originalHeight }（本地缓存）
const placedMapsData = [];      // [{ id, assetId, gridX, gridY, gridWidth, isLocked }]（镜像服务端 world.placedMaps）
const placedMapNodes = new Map();    // mapId -> Konva.Image
const placedMapOverlays = new Map(); // mapId -> { wrap, lockBtn, deleteBtn }
let selectedPlacedMapId = null;
let placedMapSeq = 0;
let mapAssetSeq = 0;
const pendingAssetUpload = new Map(); // assetId -> callback（等待服务端 mapAsset:uploaded 后执行）

// ===== 棋子 / NPC 的状态 =====
const worldTokensData = [];          // [{ color, gridX, gridY }]（镜像 world.tokens）
const worldNpcsData = [];            // [{ id, gridX, gridY, color }]（镜像 world.npcs）
const worldTokenNodes = new Map();   // color -> Konva.Circle
const worldNpcNodes = new Map();     // id -> Konva.Circle
const TOKEN_RADIUS = GRID_SIZE * 0.4;
let hpTooltip = null;                // 共享 HP tooltip 节点
let nameTooltip = null;              // 共享玩家名称 tooltip 节点（显示在棋子上方）

// ===== 笔画 / 矩形的状态 =====
const worldDrawingsData = [];        // [{ id, points, color, strokeWidth }]（镜像 world.freeDrawings）
const worldRectsData = [];           // [{ id, gridX, gridY, gridW, gridH, color, strokeWidth }]（镜像 world.rects）
const worldDrawingNodes = new Map(); // id -> Konva.Line（staticLayer）
const worldRectNodes = new Map();    // id -> Konva.Rect（staticLayer）
let drawingSeq = 0;
function genDrawId(prefix) { return `${prefix}_${Date.now()}_${++drawingSeq}`; }
// 自由笔画绘制中间状态
let isKonvaDrawing = false;
let konvaDrawPoints = [];
let konvaTempLine = null;
let currentStrokeId = null;   // 当前笔画的 id（mousedown 时生成，用于实时同步）
let lastLiveEmit = 0;         // 上次 draw:liveStroke emit 时间戳（节流）
// 矩形绘制中间状态
let isKonvaRect = false;
let konvaRectStartGrid = null;  // { gx, gy }（吸附后）
let konvaTempRect = null;
// 实时笔画节点（接收其他人绘制中的预览，id -> Konva.Line）
const liveStrokeNodes = new Map();
// 橡皮拖拽状态
let isErasing = false;

// ===== 迷雾的状态 =====
const worldFogData = [];            // [{ id, x, y, w, h }]（镜像 world.fogRects，世界像素坐标）
const worldFogNodes = new Map();    // id -> Konva.Rect（fogLayer）
let fogPatternCanvas = null;        // 预生成的马赛克 canvas（懒初始化）
// 迷雾绘制中间状态
let isKonvaFog = false;
let konvaFogStartPos = null;        // { x, y } 世界坐标（mousedown 时记录）
let konvaTempFog = null;            // 正在拖拽中的临时 Konva.Rect
// 地图拖拽时迷雾实时跟随的初始状态（DM 端视觉效果，不同步服务端）
let fogDragStartData = null;        // { origWorldX, origWorldY, wrappedFog: [{id, origX, origY}] }

function initKonvaWorld() {
    if (konvaStage) return;
    const rect = worldContainer.getBoundingClientRect();
    konvaStage = new Konva.Stage({
        container: 'konva-stage',
        width: rect.width,
        height: rect.height,
        draggable: true,
    });
    gridLayer = new Konva.Layer({ listening: false });
    staticLayer = new Konva.Layer();  // 放置地图
    fogLayer = new Konva.Layer();     // 迷雾遮罩（gridLayer 之上，棋子之下）
    dynamicLayer = new Konva.Layer(); // 棋子 + NPC
    drawingLayer = new Konva.Layer(); // 笔画/矩形（最顶，覆盖棋子）
    konvaStage.add(staticLayer);
    konvaStage.add(gridLayer);
    konvaStage.add(fogLayer);
    konvaStage.add(dynamicLayer);
    konvaStage.add(drawingLayer);

    konvaStage.on('wheel', onStageWheel);
    initStagePinchZoom();
    konvaStage.on('dragmove', onStageTransformChanged);
    konvaStage.on('dragend', onStageTransformChanged);
    // 点击空白（stage 本身）取消选中
    konvaStage.on('click tap', (e) => {
        if (!isDM) return;
        if (e.target === konvaStage) deselectPlacedMap();
    });
    // 绘图工具事件
    konvaStage.on('mousedown', onStageDrawMouseDown);
    konvaStage.on('mousemove', onStageDrawMouseMove);
    konvaStage.on('mouseup', finalizeWorldDraw);

    // 容器尺寸变化时同步 stage 与网格
    new ResizeObserver(() => {
        const r = worldContainer.getBoundingClientRect();
        konvaStage.size({ width: r.width, height: r.height });
        onStageTransformChanged();
    }).observe(worldContainer);

    onStageTransformChanged();
    initHpTooltip();
    initNameTooltip();
}

// ===== 触屏双指捏合缩放（iPad）=====
// iPad Safari 默认把双指捏合当成「缩放整个页面」：放大会顶飞布局，缩小会退到标签页总览。
// 三道一起上才真拦得住 —— viewport meta（不给页面缩放余地）、
// touch-action: none（地图区的触摸不交给浏览器）、gesture* 事件 preventDefault（Safari 专有手势）。
// 拦下来之后，双指做的事换成和滚轮一样的地图缩放（顺带支持双指平移）
let pinchState = null;   // { dist, center }：上一帧的两指间距与中点（中点是 stage 容器内坐标）

function twoFingerMetrics(touches, rect) {
    const [a, b] = touches;
    return {
        dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        center: {
            x: (a.clientX + b.clientX) / 2 - rect.left,
            y: (a.clientY + b.clientY) / 2 - rect.top
        }
    };
}

function initStagePinchZoom() {
    const el = konvaStage.container();
    el.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 2) return;
        // 第二根手指落下就不再算拖拽，否则 Konva 会跟着第一根手指把画布甩出去
        if (konvaStage.isDragging()) konvaStage.stopDrag();
        pinchState = twoFingerMetrics(e.touches, el.getBoundingClientRect());
    }, { passive: false });

    el.addEventListener('touchmove', (e) => {
        if (!pinchState || e.touches.length !== 2) return;
        e.preventDefault();
        if (konvaStage.isDragging()) konvaStage.stopDrag();
        const now = twoFingerMetrics(e.touches, el.getBoundingClientRect());
        if (!pinchState.dist || !now.dist) { pinchState = now; return; }
        const oldScale = konvaStage.scaleX();
        const newScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, oldScale * (now.dist / pinchState.dist)));
        // 上一帧中点下的世界坐标，缩放后要落回这一帧的中点：捏合的同时也能平移
        const worldPos = {
            x: (pinchState.center.x - konvaStage.x()) / oldScale,
            y: (pinchState.center.y - konvaStage.y()) / oldScale,
        };
        konvaStage.scale({ x: newScale, y: newScale });
        konvaStage.position({
            x: now.center.x - worldPos.x * newScale,
            y: now.center.y - worldPos.y * newScale,
        });
        pinchState = now;
        onStageTransformChanged();
    }, { passive: false });

    const endPinch = (e) => { if (e.touches.length < 2) pinchState = null; };
    el.addEventListener('touchend', endPinch);
    el.addEventListener('touchcancel', endPinch);
}

// Safari 的 gesture* 是页面缩放的正主，全局挡掉（浮窗里也不该缩放整页）
['gesturestart', 'gesturechange', 'gestureend'].forEach(type => {
    document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
});

function onStageWheel(e) {
    e.evt.preventDefault();
    const oldScale = konvaStage.scaleX();
    const pointer = konvaStage.getPointerPosition();
    if (!pointer) return;
    const worldPos = {
        x: (pointer.x - konvaStage.x()) / oldScale,
        y: (pointer.y - konvaStage.y()) / oldScale,
    };
    const direction = e.evt.deltaY > 0 ? -1 : 1;
    const target = direction > 0 ? oldScale * ZOOM_STEP : oldScale / ZOOM_STEP;
    const newScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, target));
    konvaStage.scale({ x: newScale, y: newScale });
    konvaStage.position({
        x: pointer.x - worldPos.x * newScale,
        y: pointer.y - worldPos.y * newScale,
    });
    onStageTransformChanged();
}

function onStageTransformChanged() {
    drawGrid();
    updateAllPlacedMapOverlays();
    if (konvaStage) konvaStage.batchDraw();
}

// 网格用 Konva.Line 绘制在 gridLayer 上，只覆盖当前可视世界范围
// 与地图共享 stage 变换，缩放/平移时永不错位
function drawGrid() {
    if (!konvaStage || !gridLayer) return;
    gridLayer.destroyChildren();
    const scale = konvaStage.scaleX();
    const left = -konvaStage.x() / scale;
    const top = -konvaStage.y() / scale;
    const right = left + konvaStage.width() / scale;
    const bottom = top + konvaStage.height() / scale;
    const startGX = Math.floor(left / GRID_SIZE);
    const endGX = Math.ceil(right / GRID_SIZE);
    const startGY = Math.floor(top / GRID_SIZE);
    const endGY = Math.ceil(bottom / GRID_SIZE);
    const stroke = 'rgba(255, 255, 255, 0.12)';
    const strokeWidth = 1 / scale; // 折算成屏幕 1px
    for (let gx = startGX; gx <= endGX; gx++) {
        const wx = gx * GRID_SIZE;
        gridLayer.add(new Konva.Line({ points: [wx, top, wx, bottom], stroke, strokeWidth, listening: false }));
    }
    for (let gy = startGY; gy <= endGY; gy++) {
        const wy = gy * GRID_SIZE;
        gridLayer.add(new Konva.Line({ points: [left, wy, right, wy], stroke, strokeWidth, listening: false }));
    }
    gridLayer.batchDraw();
}

// 世界坐标 <-> 格子坐标 工具函数
function worldToGrid(x, y) {
    return { gx: x / GRID_SIZE, gy: y / GRID_SIZE };
}
function gridToWorld(gx, gy) {
    return { x: gx * GRID_SIZE, y: gy * GRID_SIZE };
}
function snapToGrid(gx, gy) {
    return { gx: Math.round(gx), gy: Math.round(gy) };
}
function getMousePosInWorld() {
    if (!konvaStage) return null;
    const pointer = konvaStage.getPointerPosition();
    if (!pointer) return null;
    const scale = konvaStage.scaleX();
    return {
        x: (pointer.x - konvaStage.x()) / scale,
        y: (pointer.y - konvaStage.y()) / scale,
    };
}

// 渲染所有已知但尚未创建 Konva 节点的放置地图（资产已缓存时）
function renderPendingPlacedMaps() {
    placedMapsData.forEach(placed => {
        if (placedMapNodes.has(placed.id)) return;
        if (mapAssetCache[placed.assetId]) renderPlacedMap(placed);
    });
}
