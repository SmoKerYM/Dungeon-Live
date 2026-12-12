# 语音掷骰 / @ai（前端）

规则和设计决定统一写在 `lib/voice-roll/CLAUDE.md`（前后端共用一份），改这里之前先读它。
这个目录的脚本是 IIFE，加载时只定义 `window.X`，由 `public/game/main.js` 调 `init(...)` 显式传入依赖。
