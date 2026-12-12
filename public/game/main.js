/*
 * 最后加载：所有文件都就绪后启动应用，再把独立功能模块（语音掷骰、战斗轮、前情提要）接上。
 * 依赖显式通过 init 传入，不靠「顶层脚本变量恰好全局可见」这件事。
 */

function startApp() {
    applyPermissions();
    initFloatPanels();
    updateIdentityBadge();
    initHpHud();

    // 如果是玩家且还没选颜色，显示弹窗
    if (!isDM && !userColor) {
        document.getElementById('color-modal').style.display = 'flex';
    }

    // 初始化 Konva 世界（容器已默认可见）
    initKonvaWorld();
}

// 所有变量和监听器就绪后启动应用
startApp();

// 独立功能模块：先加载的 voice-roll.js / combat.js / recap.js 只定义了 window.VoiceRoll / Combat / Recap
VoiceRoll.init({
    socket,
    mountEl: document.getElementById('voice-roll-mount'),
    isDM,
    getMyCharacter: () => myCharacter,   // 用 getter：myCharacter 会在运行中被重新赋值
    getEnabled: () => voiceRollEnabled,  // 同理：joinSuccess 之后才知道服务端配没配 ASR
    escapeHtml
});

Combat.init({
    socket,
    panelEl: document.getElementById('panel-chat'),
    railBtn: document.getElementById('combat-rail-btn'),
    isDM,
    escapeHtml,
    addSystemMessage
});

Recap.init({
    socket,
    mountEl: document.getElementById('recap-mount'),
    isDM
});
