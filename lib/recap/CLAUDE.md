# 前情提要（recap）

服务端在这个目录，前端在 `public/recap/`。相关事件：`recap:*`。

## 文件
```
lib/recap/
├── index.js           # 唯一入口：recap:* 事件、录音会话（按 5 分钟一段轮换 ASR 连接）、处理阶段广播
├── store.js           # recap.json 读写（500ms 防抖）、DM 手改的清洗、AI 修订稿整份替换、清空
├── summarize.js       # summarizeRecap：调 DeepSeek，在当前内容上修订，输出完整的 {brief, people, changes}
├── context.js         # 读人名对照表 + 世界观背景，拼 ASR 热词串 / DeepSeek 输入
├── checklist.json     # 人名对照表（玩家 + NPC/势力，含别名、一句话身份）
├── world-background.txt # 世界观背景（DM 自行补充）
└── system-prompt.txt  # summarize.js 的 system prompt
public/recap/
├── recap.js           # 录音复用 /voice-roll/pcm-worklet.js
└── recap.css
```
前端入口：`Recap.init({socket, mountEl, isDM})`，渲染 `#panel-recap` 的内容。

## 规则
- **前情提要（recap）**：左侧第五个按钮「前情」。DM 点「开始录制」（点一下开始、再点一下结束，**不用按住**）口述之前的剧情，转写**不回显**给前端；结束后把「转写 + 人名对照表（`lib/recap/checklist.json`）+ 世界观背景（`lib/recap/world-background.txt`）+ 当前前情与人物」交给 DeepSeek，输出修订后的完整 `{ brief, people, changes }`。面板左 70% 正文、右 30% 重要人物表。实现全部在 `lib/recap/` 与 `public/recap/`；`server.js` 装配、`public/game/main.js` 调 `Recap.init(...)`，`game.html` 里只有按钮和空的面板外壳
- 人名纠错两道：对照表同时作为 ASR 热词（`cfg.contextPrompt`，覆盖 `asr.js` 默认的掷骰黑话）和 DeepSeek 的纠错依据。对照表里没有、AI 认为重要的新名字 `known=false`，DM 视角标黄色「新」提醒核对写法；DM 改过这个名字后标记消失
- 再次录制**不是追加**：DeepSeek 以当前内容为底稿，自己判断这次口述是续写、补细节、纠正还是删除，返回**修订后的完整**正文和人物表，服务端整份替换（不再合并，否则按口述删掉的会被加回来）。口述没涉及的部分要求原样保留 DM 的文字；`changes` 一句话说明改了什么，显示在 DM 的状态栏
- 修订底稿**一律取自 DM 前端的文本框**（DM 会手改）：`recap:stop` / `recap:retry` / `recap:text` 都带着文本框当前内容，服务端先 `setContent` 再总结，所以还在 400ms 防抖里没发出去的手改也不会漏。转写 / 总结期间编辑框只读——结果回来会整份覆盖
- 兜底：模型输出 `{"unchanged": true}`（口述里没剧情）时不改动；原本有内容、修订稿却是空的，视为出错，保留原内容并允许重试——真要清空走「清空」按钮
- 「清空」只有 DM 有，点两下（第一下变红色「确认清空？」，3 秒内再点才生效），走 `recap:clear`：正文、人物和存着的未总结转写（`pendingTranscript`）一起清掉，否则「重试总结」会把旧讲述带回来
- 转写结果**先存盘**（`pendingTranscript`）再总结：DeepSeek 失败时 DM 可点「重试总结」，不用再讲一遍。长录音按 5 分钟一段轮换 ASR 连接，某段出错时用 `err.partialText`（`asr.js` 出错时带出已识别文本）保住已识别的部分并重开一段；连续 3 次失败才收尾。上限 30 分钟；DM 掉线时照常收尾去总结
- 权限：只有 DM 能录制和编辑（服务端 `role === 'DM'` guard），玩家只读；服务端还收 `recap:cancel`，但前端目前没有「取消录制」的入口（`check-socket-events` 会把它列为单边事件）；没有内容时玩家看到「等待 DM 进行讲述…」，DM 录制 / 总结中时看到对应状态。调试：DM 控制台 `Recap.debugText('……')` 跳过 ASR
