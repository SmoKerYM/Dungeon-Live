# 战斗轮（combat）

服务端在这个目录，前端 banner 在 `public/combat/`，骰子卡片上的命中 / 未命中在 `public/game/dice-card.js`。DM 口令从 `lib/voice-roll` 的 `handleTranscript` 转进来。相关事件：`combat:*`、`dice:result`、`voice:info`。

## 文件
- `lib/combat/index.js`：`createCombat({io, filePath, getPlayerBySocketId})`；DM 口令解析、命中判定、按身份裁剪 AC
- `public/combat/combat.js`：`Combat.init({socket, panelEl, railBtn, isDM, escapeHtml, addSystemMessage})`，聊天窗顶部 banner；`Combat.sync(view)` / `Combat.isActive()`

## 规则
- **战斗轮（combat）**：DM 用语音或聊天框 `@ai` 说口令（「战斗开始 / 进入战斗轮」「怪物 AC 15 / AC 改成十八」「公开 AC / 不让玩家知道」「结束战斗」），`lib/voice-roll/index.js` 的 `handleTranscript` 遇到 `role === 'DM'` 就转给 `combat.handleDmText`——**只走规则不调 LLM**，判不出来回「没听懂」并列出可说的口令。DM 因此也有麦克风按钮和 `@ai` 建议项。DM 底栏「聊天」左边还有个「⚔️ 战斗」按钮（`toggleCombatFromRail`）：不在战斗时点它打开并固定聊天窗、进入战斗轮；战斗中按钮标红，再点只结束战斗、不动聊天窗。DM 的 banner 是 `⚔️ 战斗中 AC[输入框] ☐告知玩家 ✕`，没有「设置」按钮——改完 AC 停 0.2 秒自动同步；玩家的 banner 公开时是 `⚔️ 战斗中 AC 15`，没公开就只有 `⚔️ 战斗中`。整场战斗只有**一个**怪物 AC（用户 2026-12-12 定）
- 命中判定（本桌按 5e）：战斗中且设了 AC 时，命中投写入 `hitCheck: { hit, ac, acHidden }`——天然 20 必中、天然 1 必失，其余 `总值 >= AC` 算命中；没设 AC 就照常投、不判。**未命中照样投伤害**，但伤害行整行变灰（`DamageCard.html(..., { missed })`），卡片上醒目的红色「未命中」。玩家也能看到命中 / 未命中，只是 AC 未公开时看不到数值
- AC 未公开不是只在前端藏：`combat.emitDiceResult` 按身份逐个 socket 发 `dice:result`，`joinSuccess` 的历史也过 `combat.redactEntry`。`acHidden` 是掷骰那一刻的快照，DM 之后再公开，老卡片不补 AC
