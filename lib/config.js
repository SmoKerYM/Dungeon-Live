/**
 * 环境变量和数据文件路径的唯一出处。其余模块要配置都从这里拿，或者由 server.js 注入。
 *
 * 密钥（DEEPSEEK_API_KEY / ASR_API_KEY）只存在于服务端，浏览器永远拿不到。
 * 本地开发由 `node --env-file-if-exists=.env` 读 .env；生产是 Render 的环境变量。
 */
const path = require('path');

// 生产环境（Render）读写持久盘 /data；本地是仓库里 git-ignored 的 ./data（相对启动目录）
const DATA_DIR = process.env.NODE_ENV === 'production' ? '/data' : './data';
const dataFile = name => path.join(DATA_DIR, name);

module.exports = {
  PORT: process.env.PORT || 3000,

  FILES: {
    notes: dataFile('notes.txt'),                     // 共享笔记（纯文本）
    characters: dataFile('characters.json'),          // 角色卡
    characterNotes: dataFile('characters_notes.json'), // 登场人物表
    chatHistory: dataFile('chat_history.json'),       // 最近 100 条聊天 + 骰子
    mapAssets: dataFile('map_assets.json'),           // 地图图片（Base64，动辄几十 MB）
    world: dataFile('world.json'),                    // 地图上的一切
    uiPrefs: dataFile('ui_prefs.json'),               // DM 画笔颜色 + 每个人的窗口布局
    recap: dataFile('recap.json'),                    // 前情提要
    combat: dataFile('combat.json')                   // 战斗轮 { active, ac, revealAc }
  },

  // 主要角色的卡不允许删除（DM 也不行）——这几张是本团的主角，
  // 误删一次就得整张重填。需要调整名单时改环境变量，不用动代码
  PROTECTED_CHARACTERS: (process.env.PROTECTED_CHARACTERS || 'V,艾琳,Forsyth,禾易苇')
    .split(',').map(n => n.trim()).filter(Boolean),

  // 掉线宽限期：浏览器挂起后台标签页会中断心跳，此期间不判定玩家离开
  DISCONNECT_GRACE_MS: Number(process.env.DISCONNECT_GRACE_MS) || 120000,

  // 角色卡总结、语音掷骰兜底、前情提要共用。deepseek-flash 关掉 thinking 就够了
  DEEPSEEK: {
    apiKey: process.env.DEEPSEEK_API_KEY || '',
    model: process.env.DEEPSEEK_MODEL || 'deepseek-flash'
  },

  // 语音掷骰与前情提要的 ASR。接入地址默认走国际站通用域名，ASR_WS_URL / ASR_WORKSPACE_ID / ASR_REGION 可覆盖
  ASR: {
    apiKey: process.env.ASR_API_KEY || '',
    model: process.env.ASR_MODEL || 'qwen-audio-3.0-asr-flash-streaming',
    wsUrl: process.env.ASR_WS_URL || '',
    workspaceId: process.env.ASR_WORKSPACE_ID || '',
    region: process.env.ASR_REGION || ''
  }
};
