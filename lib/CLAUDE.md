# 服务端模块

接法见根目录 CLAUDE.md「服务端按功能分模块」：`lib/<功能>/index.js` 导出 `createX(依赖)`，返回 `{ register(socket, { getPlayer }), ... }`，由 `server.js` 装配；模块之间不互相 require。
数据读写一律走 `lib/store.js`，环境变量一律从 `lib/config.js` 拿，DeepSeek 一律走 `lib/deepseek.js`。

## 角色卡（lib/characters）
- **AI character summary**: `character:summarize` calls DeepSeek server-side (`lib/characters/summary.js` → `lib/deepseek.js`; `DEEPSEEK_API_KEY` env var — never exposed to the client) and caches the result in the character's `aiSummary`. The cache key is `characterFingerprint()`, a hash of the fields that actually change the conclusion (attributes / proficiency / saves / skills / feats) — editing HP does not trigger regeneration. Model is `deepseek-flash` with `thinking: { type: 'disabled' }`; the reasoning variant costs 3-4x for no benefit on this task
- **受保护的角色卡**：`PROTECTED_CHARACTERS`（默认 `V,艾琳,Forsyth,禾易苇`，可用同名环境变量覆盖）里的卡谁都删不掉。前端把这几行的 ✕ 换成 🔒，但**真正的拦截在服务端**——客户端是可以被绕过的
- `character:setHp` ({name, cur, max}) touches only the `hp` field and rebroadcasts `character:hpUpdated`. The HP HUD uses it rather than `character:save` because the full-card save reads the character sheet's DOM inputs, which are empty unless the sheet has been populated — saving from the HUD that way would wipe the card. Players may only set their own (`name === player.name`); the DM may set anyone's

## 聊天（lib/chat）
- Chat history retains last 100 entries total (chat messages + dice rolls), older entries dropped FIFO; system messages (joins/leaves) are NOT persisted
- Private messages (`@` mentions) are visible to **sender + target only** — the DM is NOT an implicit observer of player-to-player whispers; `joinSuccess` filters `chatHistory` per user via `isChatEntryVisibleTo()`
- `@所有人` is a normal public broadcast (highlighted client-side), not a private message

## 世界（lib/world）
- Undo/redo stack: 20 entries each, server-side memory only, cleared on restart
- `io.emit` used for all world mutations (no per-player filtering)

## 会话与掉线宽限期（lib/session）
- **Disconnect grace period** (`DISCONNECT_GRACE_MS`, default 120s, overridable via env): a dropped socket does NOT mean the player left. Browsers (Safari especially) suspend background tabs, which kills the Socket.IO heartbeat. On `disconnect` the player is only flagged `online: false` — roster entry, token, and color are all retained — and a timer runs `finalizePlayerLeave()` when it expires. Reconnecting with the same name+role inside the window silently takes over the old session (`takeOverPreviousSession()`), with no `playerJoined` system message
- A DM's seat is held for the whole grace window; only the same name may reclaim it
- `player:leave` (the 退出 button) bypasses the grace period entirely — `finalizePlayerLeave()` runs immediately, so a deliberate exit is instant while a suspended tab is not
- `selectColor` compares against colors held by *other* sockets, so a reconnecting player can re-assert their own color
- Whispers to a player mid-grace are accepted and persisted; the filtered history replay delivers them on reconnect
