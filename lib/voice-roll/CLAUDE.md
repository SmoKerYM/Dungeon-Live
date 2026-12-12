# 语音掷骰 / 聊天框 @ai

服务端在这个目录，前端在 `public/voice-roll/`（预览卡片、麦克风按钮、AudioWorklet）；骰子卡片本身在 `public/game/dice-card.js` 与 `damage-card.js`。
相关事件：`voice:*`（见根目录 CLAUDE.md 的事件表）。用例表：`node scripts/test-voice-intent.js`。

## 文件
```
lib/voice-roll/
├── index.js           # 唯一入口：voice:* 事件、pendingIntents 待确认表
├── vocab.js           # 属性/技能/别名/ASR 错字/热词的单一数据源
├── intent.js          # parseRollIntent 规则匹配 + validateIntent 严格校验
├── llm.js             # classifyWithDeepSeek 兜底分类（只输出枚举）
├── asr.js             # ASR adapter：阿里云实时识别 WebSocket 会话
├── system-prompt.txt  # llm.js 的 system prompt 原文（改它也会触发 nodemon 重启）
└── dice.js            # 调整值、中文标签、表达式、crypto 掷 d20
public/voice-roll/
├── voice-roll.js      # VoiceRoll.init({socket, mountEl, isDM, getMyCharacter, getEnabled, escapeHtml})
├── pcm-worklet.js     # AudioWorklet：48kHz Float32 → 16kHz PCM16 单声道
└── voice-roll.css
```

## 规则
- **语音掷骰（voice roll）**：玩家复述 DM 让自己做的检定（「带优势的隐匿」「过魅力豁免」「撬个锁」「命中投」），系统判出「哪类检定 × 哪一项 × 优劣势」，服务端掷 d20 并在聊天里发一张带标签的骰子卡片。实现全部在 `lib/voice-roll/`（服务端）和 `public/voice-roll/`（前端）；`server.js` 用 `createVoiceRoll(...)` 装配，`public/game/main.js` 调 `VoiceRoll.init(...)`
- 意图类型：`ability` / `save` / `skill` / `attack`（命中投）/ `initiative` / `deathSave`
- **命中投的意图结构**：规则层和 LLM 都只输出 `weaponClass`（8 类，见 `vocab.js` 的 `WEAPON_CLASSES`）+ `proficiencyOverride`（true=明说加 / false=明说不加 / null=没说）；`key`（`melee`/`ranged`/`finesse`）和「加不加熟练」**一律由服务端查表派生，不信任 LLM 给的值**。这样属性和熟练的来源都可追溯，卡片才写得出理由
- **命中投的熟练**：按武器决定（`WEAPON_CLASSES` 的 `proficient` / `proficientFor`），玩家可口头覆盖。分四档（用户 2026-09-26 定）——**人人熟练**：简易武器（刀类、飞刀、棍棒类）、徒手、临时武器（椅子酒瓶石头，以及斧头锤子撬棍铁管这些随手抓来的工具）；**只有 V**：剔骨刀（她的剧情道具，熟练和 +6 伤害都只有她有）；**只有艾琳**：军用武器（短剑细剑）、手枪、步枪、没说清哪种枪；**只有禾易苇**：符具；**不加**：未提武器（不知道拿的是什么，不猜）。玩家明说「加熟练 / 不加熟练」优先于以上全部。「熟练」只对命中投生效，其他检定类型里提到一律忽略（它们的熟练由角色卡决定）
- `proficientFor` 是按角色卡 `name` **精确匹配**的，所以 `characters.json` 里那几张 `禾易苇 6100块钱` 之类的卡拿不到符具熟练。斧头锤子撬棍铁管虽然按临时武器给熟练，伤害仍是钝器 2d6（不是临时武器的 2d4），所以它们没并进 `improvised` 类
- **命中投的属性**：`melee`（棍棒、斧锤、临时武器）用力量，`ranged`（枪）用敏捷，`mental`（符具）取智力/感知/魅力最高的，`finesse`（刀匕首、飞刀、短剑细剑、**徒手**，以及没提武器时）取力量/敏捷中较高的、相等记为敏捷（本桌规则）。`buildAttackPlan(card, intent)` 一次算出属性、是否加熟练**和两者的理由**，调整值 / label / 卡片明细全都从它出，别各算一遍
- **可观测性（用户硬性要求）**：命中投的卡片要让任何人只看这一张卡就能复核——明细行逐项写出数值和理由「15 + 3 敏捷（刀类·力敏取高）+ 2 熟练（刀类·默认熟练）= 20」，没加熟练也要显示「未加熟练（未提武器·默认不加）」；再加一行灰色小字「识别自：「原话」· 规则/AI」。对应字段是 `modifierParts`（每项带 `note`）、`transcript`、`intentSource`，和 `label` 一样必须同时走实时广播与历史回放
- 明细行的排版（各段空一格、全角「）」后不留空格）**只有一份**：`shared/dice-card.js` 的 `formatBreakdown`。服务端 `formatModifierBreakdown`、前端 `buildDiceCard` 和 `damage-card.js` 都调它（前端传 `escapeHtml`，服务端不转义）；`scripts/test-voice-intent.js` 逐字校验输出
- **伤害骰跟在命中投后面自动投出**（用户 2026-09-26 定的本桌规则，全部写在 `vocab.js` 的 `DAMAGE_CLASSES` + `WEAPON_CLASSES.damage` 里）：刀具 2d8、钝器 2d6、徒手 1d8、业余器具（飞刀、临时武器）2d4、手枪 2d10、步枪 2d12、符具 2d6（魔法伤害）。**所有二选一/三选一的调整值都取角色卡上较高的那项**——物理类取力量/敏捷较高的（并列记敏捷），符具取智力/感知/魅力最高的（并列按智→感→魅）。手枪**不加**任何调整值
- 伤害类别和武器类别是**两张表**，不是一一对应：飞刀命中投算刀（灵巧、默认熟练）但伤害算业余器具 2d4；徒手命中投和伤害都走力敏取高、伤害是自己一类的 1d8；短剑细剑伤害算刀具 2d8；斧头锤子撬棍铁管都算钝器。`剔骨刀` 和 `飞刀` 从 `knife` 里拆出来单成一类，`手枪`/`步枪` 从 `ranged` 里拆出来——因为伤害要分，命中投的口径反而没变
- **判不出武器就不投伤害**：只说「命中投」「砍他一刀」（`none`）、或只说「开枪」没说手枪还是步枪（`ranged`）时，命中投照投，伤害那行写「没听出用的什么武器 / 没听出是手枪还是步枪，伤害没投」。2d4 和 2d12 差太远，猜错比不投更糟；玩家补一句再说一次即可
- **按角色给的加值**（`WEAPON_CLASSES` 的 `proficientFor` / `damageBonus` / `damageOnlyFor`，按角色卡的 `name` 精确匹配）：符具**只有禾易苇能造成伤害**，别人用符命中投照投、伤害那行写「只有禾易苇能催动符具，伤害为 0」，也没有超自然勾选框；枪械熟练只有艾琳有、符具熟练只有禾易苇有（玩家口头说「加熟练 / 不加熟练」仍然优先）；V 用剔骨刀伤害额外 +6，别人拿同一把刀没有这个加值
- **符具的「对抗超自然生物」是预览卡片上的勾选框**（2d6 → 4d6）。口述里提到鬼怪 / 恶魔 / 影魔 / 超自然（`vocab.js` 的 `SUPERNATURAL_WORDS_CN`）时服务端在 `voice:intent` 的 `damage.supernaturalGuess` 里**预勾**，玩家仍可取消——真正投哪种只看确认时勾没勾。有这个勾选框时**强制关掉自动确认**，否则 1.5 秒倒计时投出去了玩家还没来得及勾
- 大成功（采用的那颗 d20 = 20）**骰子数翻倍**（2d8 → 4d8），调整值不翻倍；大失败（= 1，必定未命中）**不投伤害**，卡片写「大失败·未命中」。两者都按 `kept` 判断，和卡片上的大成功/大失败标记同一个依据
- 单独要一个伤害骰仍然不支持：文本里有「伤害 / damage」**且没有攻击触发词**时回 `voice:error`「伤害骰会跟着命中投一起投，不用单独投」。有触发词的（「攻击检定，顺便算伤害」）照常走命中投——判定顺序因此从「伤害优先于攻击」改成了「先看有没有攻击触发词」
- 伤害那一行的渲染在 `public/game/damage-card.js`（`window.DamageCard.html`），`public/game/dice-card.js` 的 `buildDiceCard` 里只有一行钩子；样式在 `damage-card.css`。明细行的排版和命中投那行是同一个函数（`shared/dice-card.js`）
- 意图识别是**规则优先、DeepSeek 兜底**：`parseRollIntent()` 覆盖绝大多数说法（0ms、0 成本、不会幻觉），判不出来才调 LLM。**LLM 只输出意图枚举，不掷骰、不算数、不碰角色卡数值**——它的随机数不可信、算术偶尔出错。LLM 返回的 JSON 一律过 `validateIntent()` 严格校验，任何一项不合法都按「没听懂」处理
- 规则层只认明确的攻击触发词（命中投 / 攻击检定 / attack roll / to hit…）；只描述动作的（「我砍他一刀」「偷袭」）交给 LLM。「偷袭」判成命中投而不是隐匿，「擒抱」判成运动而不是命中投——这些歧义写在 system prompt 里
- 「豁免」是**硬规则**：转写文本里出现「豁免」就走豁免路径，不交给 LLM；说了豁免却没说是哪一项 → 直接报错「没听清是哪项豁免」，不猜也不调 LLM。规则表里**只放无歧义的别名**（「撒谎」这种——自己说谎是欺瞒、看别人说谎是洞悉——必须留给 LLM）
- 数值口径：角色卡 `attributes` 里存的**已经是调整值**，不要再做 `(score-10)/2`；属性检定/比拼用纯属性调整值不加熟练（本桌规则）；不熟练的技能照样加对应属性调整值，只是不加 PB
- 掷骰在**服务端**用 `crypto.randomInt`（现有的 `dice:roll` 事件是直接信任客户端传来的 `result` 的，语音路径借机把掷骰收回服务端）。优势/劣势掷两次，`rolls` 存两颗、`kept` 存实际采用的那颗；`buildDiceCard` 的大成功/大失败按 `kept` 判断，**不能**把两颗骰子相加
- 识别结果先以预览卡片给说话者本人看：高置信度 1.5 秒倒计时自动投（可取消），低置信度必须点一下。听错后投出去的骰子是公开的、收不回来。待确认意图存在 `pendingIntents`（内存、30 秒过期、只认发起的那个 socket、确认后立即删除，一条识别只能投一次）
- **打字掷骰（聊天框 `@ai`）**：`@` 建议框里 `ai` 固定排在最后一项，选它插入 `@ai `，后面写要投什么（「@ai 带优势的隐匿」）。发送时 `sendChat` 分流到 `VoiceRoll.rollFromText()`，走的是**和语音完全同一条链路**（规则 → LLM 兜底 → 预览卡片 → 确认 → 服务端掷骰），只是不经过 ASR，因此**不需要 ASR key**；没有同名角色卡的玩家看不到这一项（`VoiceRoll.canRollFromText()`）；DM 看得到，他的 `@ai` 是战斗轮口令（见下方「战斗轮」）。只认开头的 `@ai`——句中的 `@ai` 更可能是在跟人聊 AI，仍按普通聊天发送。服务端对文字入口有 1 秒冷却（规则判不出来时会调 LLM）
- 结果条目的 `source` 区分输入方式：`'voice'`（说的）/ `'text'`（打的），卡片来源行据此写「识别自」或「来自输入」
- `voice:text`（Client → Server）同时也是调试入口：浏览器控制台里 `VoiceRoll.debugText('带优势的隐匿')` 可跳过 ASR 直接喂文本。纯函数层另有 `node scripts/test-voice-intent.js` 跑用例表（它同时导出用例表，可以把同一份期望值灌进 `@ai` 通道做端到端比对）
- 语音掷骰**否决过、别回头做的方案**：浏览器 Web Speech API（Chrome 走 Google 服务器，大陆玩家用不了；Firefox 不支持）；阿里云 ASR 的文件转写接口 `…-filetrans`（提交音频 URL → 轮询，2–3 秒的短音频延迟不可接受，省的钱一整场团不到几美分）；embedding / JEPA 类分类器（三个独立小维度，规则表 + LLM 兜底已足够，没有托管 API 还得自己攒数据训练）
- LLM **调不通**（超时/网络断/接口报错）和「听懂了但判不出来」要分开报：前者回「AI 判定服务暂时不可用」，报成「没听懂」会让玩家以为是自己说得不清楚、白白重说好几遍
- ASR（语音转文字）走阿里云 Model Studio 的实时识别 WebSocket，默认接入地址是国际站通用域名 `wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference`——文档上写的是按 workspace 分的 `wss://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/…`，但通用地址实测可用且不需要 WorkspaceId；要换地域/账号用 `ASR_WS_URL` / `ASR_WORKSPACE_ID` / `ASR_REGION` 覆盖。模型 `ASR_MODEL`（线上用 `qwen-audio-3.1-asr-flash-streaming`），key 在 `ASR_API_KEY`，和 `DEEPSEEK_API_KEY` 一样**只存在于服务端**，浏览器永远不直连 ASR
- 音频约定 **16kHz / PCM16 LE / 单声道**，前端 `pcm-worklet.js` 负责从设备采样率（通常 48kHz）降下来，每 100ms 一帧。`run-task` 里带 `input.context` 热词串（`ASR_CONTEXT_PROMPT`）——「豁免」「奥秘」「劣势」这些低频词不给上下文很容易写成同音错字，而「豁免」正是判豁免路径的硬规则依据
- 麦克风按钮按住说话、松开发送；DM 也有（说战斗轮口令），没有同名角色卡的玩家或服务端没配 ASR key（`joinSuccess` 的 `voiceRollEnabled`）时禁用。单次录音上限 8 秒（前端自动松手 + 服务端按字节数兜底），同一 socket 两次开录间隔 2 秒。`getUserMedia` 需要 HTTPS 或 localhost
