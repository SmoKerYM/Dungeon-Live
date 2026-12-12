# CLAUDE.md - Project Context

## Project Overview
DND 多人协作跑团工具 - A real-time collaborative D&D (Dungeons & Dragons) web tool supporting map sharing, token movement, drawing, character cards, and dice rolling between DM and players.

Copyright (c) 2026 Mingwei Yan. All rights reserved. No unauthorized commercial use.

## Tech Stack
- **Backend**: Node.js + Express 5 + Socket.IO 4（+ ws：连 ASR 的 WebSocket 客户端）
- **Frontend**: Vanilla HTML/CSS/JavaScript，没有构建步骤；Konva（画布）与 Shoelace（图标按钮）从 CDN 加载
- **AI**: DeepSeek（角色卡总结、语音掷骰兜底、前情提要）、阿里云实时 ASR（语音掷骰、前情提要）；key 只在服务端
- **Data**: JSON / 文本文件，没有数据库
- **Dev / Test**: nodemon；`npm test` = 纯函数用例 + socket 事件配对检查 + playwright 冒烟测试（用本机 Chrome）

## 功能细则在哪
根目录这份只写架构、约定和跨模块的坑。单个功能的规则和设计决定写在它自己的目录里，Claude Code 读到那个目录的文件时会自动加载：

| 文件 | 内容 |
|---|---|
| `lib/CLAUDE.md` | 服务端各模块：角色卡、聊天历史与私聊、世界与撤销、会话与掉线宽限期 |
| `lib/voice-roll/CLAUDE.md` | 语音掷骰 / 聊天框 `@ai`：意图识别、命中投与伤害规则、ASR |
| `lib/recap/CLAUDE.md` | 前情提要 |
| `lib/combat/CLAUDE.md` | 战斗轮与命中判定 |
| `public/game/CLAUDE.md` | 主界面前端：加载顺序、浮动窗口、聊天渲染、笔记面板、Konva 世界、iPad |

`public/voice-roll/`、`public/recap/`、`public/combat/` 里各有一份只有一两行的指路文件，指向对应的 `lib/` 文档。新写的规则放进对应功能的那份，别再堆回这里。

## File Structure
```
coc_app/
├── server.js              # 入口：起 HTTP / Socket.IO，装配 lib/ 各模块（只做接线，约 100 行）
├── package.json           # express, socket.io, ws；dev: nodemon, playwright
├── nodemon.json           # 监听 server.js / lib / public / shared，忽略 data/
├── .env.example           # Key 占位（DEEPSEEK_API_KEY / ASR_API_KEY），真实值在 .env
├── lib/                   # 服务端（见 lib/CLAUDE.md）
│   ├── config.js          # 环境变量与数据文件路径的唯一出处（PORT / FILES / DEEPSEEK / ASR / PROTECTED_CHARACTERS / DISCONNECT_GRACE_MS）
│   ├── store.js           # 数据文件读写的唯一实现：原子写（临时文件 + rename）、500ms 防抖写、退出前 flushPending
│   ├── deepseek.js        # DeepSeek chat completions 的唯一调用点 chat(cfg, {system, user, ...})；prompt 与解析归调用方
│   ├── session/index.js   # join（DM 密码 / 只能一个 DM）、selectColor、掉线宽限期与接管、player:leave、在线名单、ui_prefs
│   ├── chat/index.js      # 聊天（公开 / 私聊）、手动掷骰、骰子 reaction、最近 100 条历史与按人过滤（historyFor）
│   ├── notes/index.js     # 共享笔记 + 登场人物表
│   ├── world/index.js     # 地图资产、放置地图、棋子 / NPC、画笔 / 矩形、迷雾、服务端撤销重做
│   ├── characters/        # index.js 角色卡 character:* · summary.js + summary-prompt.txt AI 一句话总结
│   ├── voice-roll/        # 语音掷骰：index（voice:* 与待确认表）· vocab（词表单一数据源）· intent（规则 + 校验）· llm（DeepSeek 兜底）· asr · dice · system-prompt.txt
│   ├── recap/             # 前情提要：index（录音会话与阶段广播）· store · summarize · context · checklist.json · world-background.txt · system-prompt.txt
│   └── combat/index.js    # 战斗轮：DM 口令解析、命中判定、按身份裁剪 AC
├── shared/                # 前后端共用的唯一一份：Node 直接 require，浏览器经 /shared 用 <script src> 拿全局对象
│   ├── dnd-tables.js      # DndTables：属性 / 技能中文名、技能→属性
│   └── dice-card.js       # DiceCardShared：DICE_REACTIONS、明细行排版 formatBreakdown
├── public/
│   ├── index.html         # 登录页
│   ├── game.html          # 主界面：HTML 骨架 + <link>/<script> 清单
│   ├── game/              # 主界面的 CSS 与 JS（见 public/game/CLAUDE.md）
│   │   ├── shell / panels / world / chat / notes / character .css   # 按原顺序切段，层叠顺序不能调换
│   │   ├── core.js · panels.js · session.js · toolbar.js · notes.js · character.js · chat.js · dice-card.js · damage-card.js(.css)
│   │   ├── world/         # stage（图层 / 状态 / 缩放 / 网格）· tokens · drawing（画笔 / 橡皮 / 迷雾 / 撤销）· maps · sync
│   │   └── main.js        # 最后加载：startApp()，再 VoiceRoll / Combat / Recap.init(...)
│   ├── voice-roll/        # voice-roll.js（预览卡片与麦克风）· pcm-worklet.js（48kHz → 16kHz PCM16）· voice-roll.css
│   ├── recap/             # recap.js · recap.css（录音复用 /voice-roll/pcm-worklet.js）
│   └── combat/            # combat.js · combat.css（聊天窗顶部 banner）
├── scripts/
│   ├── test-voice-intent.js        # 语音掷骰纯函数的用例表
│   ├── check-socket-events.js      # 静态扫出所有 socket 事件，查单边事件并和基准比对
│   ├── socket-events.baseline.json # ↑ 的基准；有意增删事件后跑 --update 重写
│   └── smoke.js                    # 冒烟测试（见下方「Important Notes」）
├── data/                  # git-ignored，本地开发快照；生产在 Render 持久盘 /data
│   ├── characters.json        # 角色卡（按名字为 key）
│   ├── characters_notes.json  # 登场人物 [{name, info}]
│   ├── chat_history.json      # 最近 100 条聊天 + 骰子（FIFO），私聊带 `to`
│   ├── map_assets.json        # 地图图片 { assetId: { base64, originalWidth, originalHeight } }
│   ├── world.json             # placedMaps / tokens / npcs / freeDrawings / rects / fogRects
│   ├── ui_prefs.json          # DM 画笔 / 矩形颜色 + 每个人的浮动窗口布局
│   ├── recap.json             # 前情提要 { brief, people: [{name, note}], updatedAt, pendingTranscript }
│   ├── combat.json            # 战斗轮 { active, ac, revealAc }
│   └── notes.txt              # 共享笔记（纯文本）
└── images/                # git-ignored，本地测试用的地图素材
```

## Architecture
- Single-room game instance per server (no multi-room)
- Event-driven via Socket.IO with `namespace:action` pattern (e.g., `placedMap:add`, `token:move`)
- Role-based: DM vs Player, DM password is `12138`
- **Konva VTT model**: map canvas is a shared Konva.Stage world; all objects (maps, tokens, NPCs, drawings) use grid coordinates (`gridX/gridY`, 1 grid = 50px at zoom=1)
- **服务端按功能分模块**：每个功能是 `lib/<功能>/index.js`，导出 `createX(依赖)`，返回 `{ register(socket, { getPlayer }), ...对外的查询函数 }`。`server.js` 启动时把每个模块创建一次、每个新连接调一遍 `register`。状态归各模块自己（内存里），落盘统一走 `lib/store.js`。模块之间要的东西（取身份、取角色卡、往聊天历史里写、joinSuccess 拼状态）一律由 `server.js` 以函数注入，**模块绝不 `require('../../server')`**，也不互相 require。新加功能照这个样子写
- **前端没有构建步骤**：`game.html` 只是 HTML 骨架，样式和脚本在 `public/game/`，用 `<link>` / 普通 `<script src>` 引入（**不是 ES module**），顶层变量和函数共享同一个全局作用域。代价是加载顺序有讲究（`core.js` 第一个、`main.js` 最后），细则见 `public/game/CLAUDE.md`。较大的独立功能（语音掷骰、前情提要、战斗轮）是 IIFE，加载时只定义 `window.X`，由 `main.js` 用 `init(...)` 显式传入依赖
- **全屏地图外壳**：没有侧边栏和标签栏，Konva 地图铺满视口，其余一切都是贴墙按钮呼出的浮动窗口（悬浮 350ms 展开、点击固定、按用户名记住位置），细则见 `public/game/CLAUDE.md`
- **Independent viewport**: every client controls their own zoom/pan on the Konva stage; transforms are not broadcast
- **World authority**: server holds canonical `world` object; all mutations go through socket events with DM guard; undo/redo stack maintained server-side (20 entries, memory only)

## Key Conventions
- **Language**: UI text and comments in Chinese (简体中文), code identifiers in English
- **Variables**: camelCase for JS, kebab-case for CSS classes/HTML IDs, UPPERCASE for constants
- **Booleans**: `is*` prefix (isDM, isLocked, isPainting)
- **Functions**: named `function` declarations for top-level, arrow functions for callbacks
- **Socket events**: `namespace:action` pattern (e.g., `character:save`, `draw:rect`)
- **Permissions**: guard clause pattern `if (player?.role !== 'DM') return;`
- **Error handling**: try/catch with `console.error('中文描述:', err)`
- **Strings**: template literals with Chinese text

## Socket.IO Event Map

### Client -> Server
| 模块 | Events |
|-----------|--------|
| 会话 `lib/session` | `join`（`{ name, role, password }`）, `selectColor`, `player:leave`（主动退出，不走宽限期）, `layout:save`（每人每个浮动窗口的锚点 / 尺寸 / 固定状态）, `uiPrefs:save`（仅 DM：画笔 / 矩形颜色） |
| 地图资产 | `mapAsset:upload`（仅 DM）, `mapAsset:fetch`, `mapAsset:remove`（仅 DM：连同所有放置实例一起删，不进撤销栈） |
| 放置地图（仅 DM） | `placedMap:add`, `placedMap:move` / `placedMap:resize`（可附带被包住的迷雾和对象的新坐标）, `placedMap:setLock`, `placedMap:setBound`（不进撤销栈）, `placedMap:remove` |
| 棋子 | `token:spawn` / `token:move`（玩家只能动自己颜色的）, `token:clearAll`（仅 DM） |
| NPC（仅 DM） | `npc:spawn`, `npc:move`, `npc:remove`, `npc:clearAll` |
| 画笔（仅 DM） | `draw:freeStroke`, `draw:rect`, `draw:liveStroke`（实时预览，不存档）, `draw:remove`, `draw:clearAll` |
| 迷雾（仅 DM） | `fog:add`（`{ x, y, w, h }`，世界像素）, `fog:remove`（DM 双击迷雾） |
| 撤销（仅 DM） | `history:undo`, `history:redo` |
| 角色卡 | `character:list`, `character:load`, `character:save`, `character:delete`（仅 DM）, `character:setHp`, `character:summarize` |
| 笔记 | `notes:update`, `characterNotes:update`（所有人可编辑） |
| 聊天 | `chat:message`（payload `{ message, to }`，`to` 为玩家名时是私聊）, `dice:roll`（手动掷骰，结果由客户端算）, `dice:react`（`{ id, emoji }`，再点一次同一个是取消；自己的骰子也能点） |
| 语音掷骰 | `voice:start`, `voice:chunk`（ArrayBuffer，16kHz PCM16 单声道）, `voice:stop`, `voice:cancel`, `voice:confirm`（`{ intentId, supernatural }`，后者是符具攻击时勾的「对抗超自然生物」）, `voice:text`（`{ text, via }`：跳过 ASR 直接喂文本，`via='text'` 是聊天框 @ai） |
| 前情提要 | `recap:fetch`（任何人）；DM 专用：`recap:start`, `recap:chunk`（ArrayBuffer，16kHz PCM16 单声道）, `recap:stop`（`{ brief, people }`＝文本框当前内容）, `recap:cancel`（服务端有处理，前端没有入口）, `recap:retry`（同上）, `recap:update`（`{ brief, people }`）, `recap:clear`, `recap:text`（调试：跳过 ASR） |
| 战斗轮 | 全部仅 DM：`combat:start`, `combat:end`, `combat:setAc`（`{ ac }`，1~40）, `combat:setReveal`（`{ reveal }`） |

### Server -> Client
| Event | Description |
|-------|-------------|
| `joinSuccess` | 加入成功，只发给本人：身份、`takenColors`、`voiceRollEnabled`、`protectedCharacters`、DM 的 `uiPrefs`、自己的 `layout`、`combat` 视图，以及 `gameState: { players, notes, characterNotes, chatHistory（按人过滤私聊、按身份抹 AC）, world }` |
| `joinError` | DM 密码错 / 已有 DM 在房间中 |
| `playerJoined` / `playerLeft` / `dmLeft` | 有人加入（宽限期内的重连不发）/ 真正离开（宽限期到期或主动退出）/ DM 离开 |
| `colorSelected` / `takenColors` / `colorError` | `{ socketId, name, color, characterHP }` / 已被占用的颜色 / 颜色被别人占了（只发给本人） |
| `roster:sync` | Broadcasts online roster `[{ name, role, color, online }]` (join / color pick / disconnect / grace expiry) |
| `mapAsset:uploaded` / `mapAsset:fetched` | 上传确认 `{ assetId }` / 按需返回 Base64 |
| `mapAsset:notFound` | 要的资产不存在（**前端目前没有监听**，`check-socket-events` 会把它列为单边事件） |
| `mapAsset:removed` | DM 删了资产 `{ assetId }`，各端连同实例一起清掉 |
| `placedMap:added/moved/resized/lockSet/boundSet/removed` | 放置地图的变更广播 |
| `token:spawn/move/clearAll/remove` | 棋子变更；`token:remove` 是玩家真正离开时删他的棋子 |
| `npc:spawn/move/remove/clearAll` | NPC 变更 |
| `draw:freeStroke/rect/liveStroke/remove/clearAll` | 画笔变更（`freeStroke` / `rect` / `liveStroke` 只广播给其他人，DM 自己是乐观渲染） |
| `fog:added` / `fog:removed` | 迷雾变更 |
| `world:sync` | Full world snapshot after undo/redo |
| `character:listResult` / `character:loaded` / `character:notFound` | 角色卡名单 `{ names }` / 整张卡 / 没有这张卡 `{ name }` |
| `character:saved` / `character:error` | 保存成功 `{ name, isNew }` / 出错 `{ message }`（含删受保护的卡） |
| `character:hpUpdated` | 血量变更广播 `{ name, hp }` |
| `character:summaryPending` / `character:summary` | AI 总结生成中 / 结果 `{ name, summary, cached }` 或 `{ name, error }` |
| `character:deleted` | DM 删卡后广播 `{ name, names }`：各端刷新名单；卡主清空血条与掷骰可用性，正在查看这张卡的面板关掉 |
| `characterNotes:sync` | Broadcasts updated character records |
| `notes:sync` | 共享笔记（只发给其他人） |
| `chat:message` | Chat payload; carries `to` + `toRole` when private (sent only to sender + target) |
| `dice:result` | 掷骰结果（手打与语音同一事件），带 `id`；战斗中的命中投带 `hitCheck`，AC 未公开时按身份逐个 socket 发（玩家那份 `ac` 为 null） |
| `chat:error` | Private-message failure sent back to sender only (offline target / self-whisper) |
| `chat:notice` | Sender-only hint that the whisper target is mid-grace and will receive it on reconnect |
| `voice:intent` | 语音掷骰的识别结果预览，**只发给说话者**：`{ intentId, transcript, intent, label, expr, modifier, damage, source, confidence, autoConfirm }`；符具攻击时 `damage.supernaturalGuess` 表示要预勾「对抗超自然生物」 |
| `voice:partial` | 录音中的实时转写，只发给说话者 |
| `voice:error` | 语音掷骰的中文错误提示，只发给说话者（没听清是哪项豁免 / 没听懂 / 未找到同名角色卡 / 说太快了） |
| `combat:sync` | 战斗轮状态 `{ active, ac, acSet, revealAc }`，**按身份逐个 socket 发**：AC 未公开时玩家拿到的 `ac` 是 null |
| `voice:info` | DM 口令的执行回执（「怪物 AC 设为 15」），只发给 DM |
| `dice:reactions` | 某张骰子卡片的 reaction 全量 `{ id, reactions: { emoji: [name...] } }` |
| `recap:sync` | 前情提要全文 `{ brief, people: [{name, note, known}], updatedAt }`；`known=false` 表示对照表里没有、AI 新加的名字 |
| `recap:status` | 处理阶段（公开广播）`{ phase: idle/recording/transcribing/summarizing, message, canRetry, asrEnabled, llmEnabled }` |

## Data Models

### 服务端状态（各模块各管一份，下面按模块列在一起）
```javascript
{
  // lib/session
  dm: { socketId, name },
  players: Map<socketId, { name, color, role, online, disconnectedAt? }>,
  // lib/notes
  notes: "string",
  characterNotes: [{ name, info }],
  // lib/chat
  chatHistory: [{ type: 'chat'|'dice', name, role, ..., to?, toRole?, timestamp }],  // max 100, FIFO; `to` marks a private message
  // 所有 dice 条目带 { id, reactions?: { emoji: [name...] } }；战斗中命中投还带 hitCheck: { hit, ac, acHidden }
  // 语音掷骰的 dice 条目额外带 { kept, advantage, label, source: 'voice' }
  // 命中投还带 { modifierParts: [{name, value, note}], transcript, intentSource: 'rule'|'llm' }
  //           以及 damage: null | { rolled: false, note } | { rolled: true, label, expr, rolls, parts, modifier, total, crit, ... }
  // lib/session
  uiPrefs: { penColor, rectColor, layouts: { "<userName>": { "<panelId>": { ax, ox, ay, oy, w, h, pinned, x, y } } } },
  // lib/world
  mapAssets: { "asset_xxx": { base64, originalWidth, originalHeight } },
  world: {
    placedMaps: [{ id, assetId, gridX, gridY, gridWidth, isLocked, isBound }],
    tokens:     [{ id, color, gridX, gridY }],
    npcs:       [{ id, gridX, gridY, color }],
    freeDrawings: [{ id, points: [x,y,...], color, strokeWidth }],
    rects:        [{ id, gridX, gridY, gridW, gridH, color, strokeWidth }],
    fogRects:     [{ id, x, y, w, h }]
  }
}
```

### Character Card (data/characters.json)
```javascript
{
  "CharName": {
    name, hp: { cur, max },
    ac,                 // 护甲等级，默认 12；老卡没有这个字段，前端按 DEFAULT_AC 显示、保存时补上
    proficiencyBonus,
    attributes: { strength, dexterity, constitution, intelligence, wisdom, charisma },
    savingThrows: [],   // max 2
    skills: [],         // max 4
    feats: [{ name, description }],
    aiSummary: { text, fingerprint, at }   // DeepSeek 生成的一句话总结 + 输入指纹（可选字段）
  }
}
```

## Commands
```bash
npm install     # Install dependencies
npm run dev     # Development server (nodemon, http://localhost:3000)
npm start       # Production server
npm test        # 语音掷骰用例 + socket 事件配对 + 冒烟测试（冒烟需要本机装了 Google Chrome）
```

## Important Notes（跨模块）
- HTML **and every standalone `.js` / `.css`** (under `public/` and `/shared`) are served with `Cache-Control: no-cache` (see `staticOptions` in `server.js`): there is no build step and no content hashes in file names, so any cached file freezes that part of the frontend on an old build until a hard refresh. `no-cache` only forces ETag revalidation — unchanged content still returns 304
- `data/` is **git-ignored**. Production (`NODE_ENV=production`) reads and writes the Render persistent disk at `/data` (paths in `lib/config.js` `FILES`); the repo's `data/` is only a local dev snapshot, so untracking it cannot affect deployed data. `map_assets.json` alone runs to tens of MB of Base64
- Map images are Base64-encoded and can be large (50MB max buffer); stored in `data/map_assets.json`
- 所有数据文件都经 `lib/store.js` 落盘，**一律原子写**（先写 `xxx.tmp` 再 rename），进程在写到一半时被杀也只会留下完整的旧文件——否则下次启动读到半个 JSON 会按空数据起来，再一保存就把旧数据覆盖了
- 防抖 500ms 写：`world.json`、`chat_history.json`、`ui_prefs.json`、`recap.json`（`store.scheduleJson`，传取值函数，落盘那一刻再取——撤销会把 `world` 整个换掉）。立即写：`notes.txt`、`characters_notes.json`、`characters.json`、`map_assets.json`、`combat.json`（笔记和登场人物的防抖在客户端）
- `server.js` 收到 SIGTERM / SIGINT 时先 `store.flushPending()` 再退出：Render 每次部署都先发 SIGTERM，不刷会丢掉最后 500ms 内的改动（冒烟测试最后一步专门测这个）
- **共享笔记的接线是承重墙，别再删**：左侧 textarea 的 `oninput` → `notes:update`（500ms 防抖）和 `socket.on('notes:sync')` 缺一不可。这两段曾在 `93db83e` 的全屏重构里被整段删掉，笔记框退化成只读一次的本地草稿纸——`joinSuccess` 照样灌内容进来，界面毫无异常，但写进去的字既不落盘也不同步；服务器一重启（每次部署）客户端重连，`joinSuccess` 就用服务端旧副本把浏览器里未保存的文字覆盖掉。2026-09-26 三名玩家一整天的笔记因此全部丢失、无法找回（`data/` 不在 git 里也没有备份）。改动这块之后必须实测完整往返：写 → `data/notes.txt` 变了 → 另一个客户端收到 → 刷新后还在（`scripts/smoke.js` 自动走这一遍；`scripts/check-socket-events.js` 能在不开浏览器的情况下抓出「接线被删」）
- Player colors: orange, yellow, green, blue, purple (5 slots)
- DM-only UI elements use `.dm-only` CSS class
- Grid: 1 grid = 50px (`GRID_SIZE`) at zoom=1; all object coords in `gridX/gridY` (float)
- **改 socket 接线、挪代码之后跑 `npm test`**：`scripts/check-socket-events.js` 不开浏览器就能抓出「有人发没人收 / 有人收没人发」，并和 `scripts/socket-events.baseline.json` 比对——有意增删事件后跑 `node scripts/check-socket-events.js --update` 重写基准。`scripts/smoke.js` 起独立端口 + 临时空数据（不碰 `./data`、不调 AI），用本机 Chrome 开 DM 和两个玩家的页面走一遍：聊天、掷骰、`@ai` 命中投、reaction、笔记往返（含刷新）、战斗轮、浮动窗口（悬浮展开、固定、避让、拖动与缩放落盘、视口变化按锚点还原）、棋子拖动、画笔 / 矩形 / 橡皮、撤销重做、地图上传与拖动联动和四角控件、私聊（旁人和 DM 看不到，刷新重放也看不到）、登场人物表、角色卡编辑保存与两步删除、血条 ±、NPC、迷雾（玩家不透明 / DM 半透明）、主动退出，最后测 SIGTERM 落盘。**没覆盖**：真实的 DeepSeek / ASR、麦克风、前情提要、掉线宽限期、iPad 触控。目前已知的单边事件只有 `recap:cancel`（前端没入口）和 `mapAsset:notFound`（前端没监听）
