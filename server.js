/**
 * 入口：起 HTTP / Socket.IO，把各功能模块装起来。业务逻辑全在 lib/ 里，这里只做接线。
 *
 * 每个模块都是同一种接法：createX(依赖) 在启动时创建一次（状态归模块自己），
 * 每个新连接调一次 register(socket, { getPlayer })。模块之间要的东西都由这里注入，
 * 模块绝不反过来 require('../../server')。
 */
const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');
const path = require('path');

// 环境变量与数据文件路径都在 lib/config.js；读写盘都走 lib/store.js（原子写 + 防抖 + 退出前落盘）
const { PORT, FILES, PROTECTED_CHARACTERS, DISCONNECT_GRACE_MS, DEEPSEEK, ASR } = require('./lib/config');
const store = require('./lib/store');
const { createSession } = require('./lib/session');       // 加入 / 选色 / 掉线宽限期 / 窗口布局
const { createChat } = require('./lib/chat');             // 聊天、手动掷骰、骰子 reaction、历史
const { createNotes } = require('./lib/notes');           // 共享笔记 + 登场人物
const { createCharacters } = require('./lib/characters'); // 角色卡 + AI 一句话总结
const { createWorld } = require('./lib/world');           // 地图 / 棋子 / 画笔 / 迷雾 / 撤销重做
const { createVoiceRoll } = require('./lib/voice-roll');  // 语音掷骰 + 聊天框 @ai
const { createRecap } = require('./lib/recap');           // 前情提要
const { createCombat } = require('./lib/combat');         // 战斗轮

const app = express();
const server = createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 50 * 1024 * 1024, // 50MB - 支持大尺寸地图图片
  pingTimeout: 60000,
  transports: ['websocket'] // 强制 WebSocket，避免 HTTP polling 被浏览器后台节流断线
});

// 静态文件服务
const staticOptions = {
  setHeaders(res, filePath) {
    // 前端没有构建步骤、文件名里也没有内容哈希：任何一个 html / js / css 被浏览器启发式缓存住，
    // 玩家拿到的就是那部分的旧版前端。
    // no-cache 只是要求每次带 ETag 回源校验，内容没变仍走 304，开销很小。
    if (/\.(html|js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  }
};
// public/ 下各目录的 CLAUDE.md 是给开发看的说明，不对外提供
app.use((req, res, next) => (req.path.toLowerCase().endsWith('.md') ? res.status(404).end() : next()));
app.use(express.static(path.join(__dirname, 'public'), staticOptions));
// 前后端共用的纯数据 / 纯函数（服务端直接 require 同一批文件）
app.use('/shared', express.static(path.join(__dirname, 'shared'), staticOptions));

// ---- 装配 ----
// session 在玩家加入时要拼上其他模块的状态，而 chat / combat 又要靠 session 认人：
// 互相引用的地方都写成箭头函数，只在运行时（有人连进来之后）才取值，启动顺序就无所谓了
const world = createWorld({ io, files: FILES });
const notes = createNotes({ io, files: FILES });
const characters = createCharacters({ io, file: FILES.characters, protectedNames: PROTECTED_CHARACTERS, deepseek: DEEPSEEK });
const session = createSession({
  io,
  file: FILES.uiPrefs,
  graceMs: DISCONNECT_GRACE_MS,
  getCharacterHP: name => characters.getHP(name),
  removePlayerToken: color => world.removeToken(color),
  getJoinState: (name, role) => ({
    voiceRollEnabled: voiceRoll.isEnabled(),
    protectedCharacters: PROTECTED_CHARACTERS,
    combat: combat.viewFor(role),
    notes: notes.get().notes,
    characterNotes: notes.get().characterNotes,
    chatHistory: chat.historyFor(name, role),
    world: world.get()
  })
});
// 战斗轮：AC 未公开时要按身份裁剪广播，所以要能按 socket 查身份
const combat = createCombat({ io, filePath: FILES.combat, getPlayerBySocketId: id => session.getPlayer(id) });
const chat = createChat({ io, file: FILES.chatHistory, session, redactEntry: (e, role) => combat.redactEntry(e, role) });
const voiceRoll = createVoiceRoll({
  io,
  getCharacter: name => characters.get(name),
  appendChatHistory: entry => chat.append(entry),
  deepseek: DEEPSEEK,
  asr: ASR,
  combat
});
// 前情提要：复用语音掷骰的 ASR 配置和角色卡总结的 DeepSeek 配置
const recap = createRecap({ io, filePath: FILES.recap, deepseek: DEEPSEEK, asr: ASR });

// session 放最后：几个模块都挂了 disconnect，session 的那个（标记掉线、开始宽限期）一直是最后执行的
const modules = [world, voiceRoll, combat, chat, recap, notes, characters, session];

io.on('connection', (socket) => {
  console.log(`用户连接: ${socket.id}`);
  const ctx = { getPlayer: () => session.getPlayer(socket.id) };
  for (const m of modules) m.register(socket, ctx);
});

// Render 每次部署都先发 SIGTERM：退出前把还压在防抖里的写入落盘，否则会丢掉最后 500ms 的改动
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    store.flushPending();
    process.exit(0);
  });
}

// 启动服务器
server.listen(PORT, () => {
  console.log(`服务器运行在 http://localhost:${PORT}`);
});
