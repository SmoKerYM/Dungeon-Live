/*
 * 聊天窗：消息渲染（分组、日期分隔、折叠、@ 与链接高亮）、@ 建议框、私聊、
 * 输入框历史（↑↓）、/2d6+3 与骰子面板的手动掷骰，以及聊天类 socket 事件。
 * 骰子卡片本身在 dice-card.js。
 */

// --- DOM 元素 ---
const chatPanelMessages = document.getElementById('chat-panel-messages');

// --- 骰子系统 ---
function rollDice(sides, element) {
    const valEl = element.querySelector('.dice-val');
    let count = 0;
    let finalResult;

    const interval = setInterval(() => {
        finalResult = Math.floor(Math.random() * sides) + 1;
        valEl.innerText = finalResult;
        if (count++ > 8) {
            clearInterval(interval);
            // 发送骰子结果
            socket.emit('dice:roll', { sides, result: finalResult });
        }
    }, 40);
}

// --- 聊天系统 ---
// 头像配色：玩家用自选颜色，DM 用红色，未选色用灰色
const PLAYER_COLOR_HEX = {
    orange: '#e67e22', yellow: '#f1c40f', green: '#27ae60',
    blue: '#3498db', purple: '#9b59b6'
};
const DM_AVATAR_HEX = '#e74c3c';
const NO_COLOR_HEX = '#7f8c8d';
const MENTION_ALL = '所有人';
// 聊天框里 @ai 把后面的话交给掷骰识别（和语音同一条链路，只是不经过语音识别）
const MENTION_AI = 'ai';
const MAX_CHAT_LOG = 500;

let rosterData = [];   // 在线名单 [{ name, role, color }]，由 roster:sync 维护
const chatLog = [];    // 本地消息流，名单变化时据此重渲染

// 消息是否由我发出
function isMyMessage(entry) {
    return entry.name === userName && entry.role === userRole;
}

// 列表中显示的称呼：DM 统一显示为 "DM"
function displayName(entry) {
    return entry.role === 'DM' ? 'DM' : entry.name;
}

function avatarColor(name, role) {
    if (role === 'DM') return DM_AVATAR_HEX;
    const found = rosterData.find(r => r.name === name);
    return PLAYER_COLOR_HEX[found && found.color] || NO_COLOR_HEX;
}

function avatarHtml(name, role, cls) {
    const bg = avatarColor(name, role);
    // 浅色底用黑字保证可读性
    const fg = (bg === '#f1c40f') ? '#000' : '#fff';
    const initial = (name || '?').trim().charAt(0).toUpperCase();
    return `<div class="${cls}" style="background: ${bg}; color: ${fg};">${escapeHtml(initial)}</div>`;
}

function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 正文里同时处理 @提及 与链接：两者走同一次扫描，避免互相切碎
const URL_PATTERN = /https?:\/\/[^\s<>"']+/;
const URL_TRAILING = /[.,;:!?)\]}。，；：！？、）】」』]+$/;

function renderMessageHtml(message) {
    const names = [MENTION_ALL, ...rosterData.map(r => r.name)]
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);
    const hasNames = names.length > 0;
    const alts = [];
    if (hasNames) alts.push('@(' + names.map(escapeRegExp).join('|') + ')');
    alts.push('(' + URL_PATTERN.source + ')');
    const pattern = new RegExp(alts.join('|'), 'g');
    const mentionIdx = hasNames ? 1 : 0;
    const urlIdx = hasNames ? 2 : 1;

    let out = '', last = 0, m;
    while ((m = pattern.exec(message)) !== null) {
        out += escapeHtml(message.slice(last, m.index));
        last = m.index + m[0].length;
        if (mentionIdx && m[mentionIdx] !== undefined) {
            out += `<span class="mention">@${escapeHtml(m[mentionIdx])}</span>`;
            continue;
        }
        // 结尾的标点多半属于句子而不是链接
        let url = m[urlIdx], tail = '';
        const trail = url.match(URL_TRAILING);
        if (trail) { tail = trail[0]; url = url.slice(0, -tail.length); }
        if (url) {
            out += `<a href="${escapeAttr(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`;
        }
        out += escapeHtml(tail);
    }
    return out + escapeHtml(message.slice(last));
}

// --- 时间显示 ---
const GROUP_WINDOW_MS = 5 * 60 * 1000;   // 超过这个间隔就不再算「连发」
const FOLD_CHARS = 420;
const FOLD_LINES = 10;

function pad2(n) { return String(n).padStart(2, '0'); }

function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function fmtFull(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
           `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function fmtDay(ts) {
    const d = new Date(ts), now = new Date();
    if (sameDay(d, now)) return '今天';
    if (sameDay(d, new Date(now.getTime() - 86400000))) return '昨天';
    return `${d.getMonth() + 1}月${d.getDate()}日`;
}

// 回放历史时跨天的地方插一条分隔
function dayDividerFor(entry, prev) {
    if (!entry.timestamp || !prev || !prev.timestamp) return null;
    if (sameDay(new Date(entry.timestamp), new Date(prev.timestamp))) return null;
    const div = document.createElement('div');
    div.className = 'chat-day-divider';
    div.textContent = fmtDay(entry.timestamp);
    return div;
}

// 同一人短时间内连发视为一组：后续几条省掉头像和名字
function canGroup(entry, prev) {
    if (!prev || entry.kind !== 'chat' || prev.kind !== 'chat') return false;
    if (entry.name !== prev.name || entry.role !== prev.role) return false;
    if ((entry.to || null) !== (prev.to || null)) return false;
    if (!entry.timestamp || !prev.timestamp) return true;   // 旧历史没时间戳，只按发送者判断
    const gap = entry.timestamp - prev.timestamp;
    return gap >= 0 && gap <= GROUP_WINDOW_MS;
}

function shouldFold(text) {
    return text.length > FOLD_CHARS || text.split('\n').length > FOLD_LINES;
}

// 展开面板的气泡（自己靠右，别人靠左，系统与骰子居中）
function buildBubbleMessage(entry, prev) {
    if (entry.kind === 'system') {
        const div = document.createElement('div');
        div.className = 'panel-msg system';
        div.innerHTML = `<div class="panel-system-text">${escapeHtml(entry.message)}</div>`;
        return div;
    }
    if (entry.kind === 'dice') return wrapDiceReactions(buildDiceCard(entry), entry);

    const div = document.createElement('div');
    const isMine = isMyMessage(entry);
    const grouped = canGroup(entry, prev);
    div.className = 'panel-msg'
        + (isMine ? ' mine' : (entry.role === 'DM' ? ' from-dm' : ''))
        + (grouped ? ' grouped' : '');
    const tag = entry.to
        ? `<div class="panel-private-tag">🔒 ${escapeHtml(isMine ? '私聊 → ' + entry.to : '私聊给我')}</div>`
        : '';
    const time = fmtTime(entry.timestamp);
    const folded = shouldFold(entry.message);
    div.innerHTML =
        `<div class="panel-sender">${escapeHtml(displayName(entry))}` +
            (time ? `<span class="panel-time">${time}</span>` : '') +
        '</div>' +
        tag +
        '<div class="panel-row">' +
            avatarHtml(entry.name, entry.role, 'panel-avatar') +
            '<div class="panel-body">' +
                `<div class="panel-bubble${entry.to ? ' private' : ''}${folded ? ' folded' : ''}"` +
                    (entry.timestamp ? ` title="${escapeAttr(fmtFull(entry.timestamp))}"` : '') + '>' +
                    renderMessageHtml(entry.message) +
                '</div>' +
                (folded ? '<button class="bubble-fold">展开</button>' : '') +
            '</div>' +
        '</div>';
    if (folded) {
        const btn = div.querySelector('.bubble-fold');
        const bubble = div.querySelector('.panel-bubble');
        btn.addEventListener('click', () => {
            btn.textContent = bubble.classList.toggle('folded') ? '展开' : '收起';
        });
    }
    return div;
}

// 一条消息可能带出一个日期分隔；跨天时同时切断连发分组
function chatNodesFor(entry, prev) {
    const frag = document.createDocumentFragment();
    const divider = dayDividerFor(entry, prev);
    if (divider) frag.appendChild(divider);
    frag.appendChild(buildBubbleMessage(entry, divider ? null : prev));
    return frag;
}

// --- 滚动位置 ---
// 用户往上翻历史时不该被新消息强行拉到底，改成给一个可点的提示
function isChatAtBottom() {
    const el = chatPanelMessages;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 48;
}

function scrollChatToBottom() {
    chatPanelMessages.scrollTop = chatPanelMessages.scrollHeight;
    document.getElementById('chat-jump-latest').classList.remove('show');
}

function appendChatEntry(entry) {
    const stick = isChatAtBottom();
    chatLog.push(entry);
    if (chatLog.length > MAX_CHAT_LOG) chatLog.shift();
    chatPanelMessages.appendChild(chatNodesFor(entry, chatLog[chatLog.length - 2] || null));
    if (stick) scrollChatToBottom();
    else document.getElementById('chat-jump-latest').classList.add('show');
    flagChatMention(entry);
}

// 名单变化后重渲染（头像颜色 / @高亮依赖名单）
function rerenderChat() {
    const stick = isChatAtBottom();
    const prevTop = chatPanelMessages.scrollTop;
    chatPanelMessages.innerHTML = '';
    chatLog.forEach((entry, i) => {
        chatPanelMessages.appendChild(chatNodesFor(entry, chatLog[i - 1] || null));
    });
    // 内容没变，高度也没变，直接把滚动位置放回去
    if (stick) scrollChatToBottom(); else chatPanelMessages.scrollTop = prevTop;
}

function clearChatLog() {
    chatLog.length = 0;
    chatPanelMessages.innerHTML = '';
    document.getElementById('chat-jump-latest').classList.remove('show');
}

// 用户自己滚回底部后，提示就不用留着了
chatPanelMessages.addEventListener('scroll', () => {
    if (isChatAtBottom()) document.getElementById('chat-jump-latest').classList.remove('show');
});

// 被私聊或被 @ 到，且聊天窗没开着 -> 红点
function flagChatMention(entry) {
    if (entry.kind !== 'chat' || isMyMessage(entry)) return;
    const hitMe = entry.to === userName || entry.message.includes('@' + userName);
    if (!hitMe) return;
    if (document.getElementById('panel-chat').classList.contains('show')) return;
    document.getElementById('chat-badge').classList.add('show');
}

function addChatMessage(data) {
    appendChatEntry({
        kind: 'chat',
        name: data.name,
        role: data.role,
        message: data.message,
        to: data.to || null,
        timestamp: data.timestamp || Date.now()
    });
}

// 实时广播用 playerName，历史回放用 name
function addDiceMessage(data) {
    appendChatEntry({
        kind: 'dice',
        name: data.playerName || data.name,
        role: data.role,
        sides: data.sides,
        result: data.result,
        expr: data.expr || null,
        rolls: data.rolls || null,
        modifier: data.modifier || 0,
        count: data.count || 1,
        // 语音掷骰的额外字段（手打掷骰没有，为 undefined）
        label: data.label || null,
        advantage: data.advantage || 'normal',
        kept: typeof data.kept === 'number' ? data.kept : null,
        // 命中投的可观测性字段：逐项明细（含理由）、识别原话、判定来源。
        // 实时广播与 joinSuccess 的历史回放都走这里，两条路径显示才会一致
        modifierParts: Array.isArray(data.modifierParts) ? data.modifierParts : null,
        transcript: data.transcript || '',
        intentSource: data.intentSource || null,
        source: data.source || null,
        // 伤害骰（只有命中投有）：渲染在 /game/damage-card.js 里
        damage: data.damage || null,
        // 战斗轮里的命中判定：{ hit, ac, acHidden }；AC 未公开时玩家拿到的 ac 是 null
        hitCheck: data.hitCheck || null,
        // reaction：id 是服务端给的（老历史条目没有 id，就不能点 reaction）
        id: data.id || null,
        reactions: data.reactions || {},
        timestamp: data.timestamp || Date.now()
    });
}

function addSystemMessage(message) {
    appendChatEntry({ kind: 'system', message, timestamp: Date.now() });
}

// --- @ 提及建议框 ---
// 同一时刻只有一个输入框被聚焦，用单一上下文即可
let mentionCtx = null;   // { input, popup, start, items, index }

// 取出光标前正在输入的 @片段（@ 必须位于行首或空白之后）
function getMentionQuery(input) {
    const caret = input.selectionStart;
    const text = input.value.slice(0, caret);
    const at = text.lastIndexOf('@');
    if (at === -1) return null;
    if (at > 0 && !/\s/.test(text[at - 1])) return null;
    const query = text.slice(at + 1);
    if (query.length > 20) return null;   // 超长视为普通文本
    return { start: at, query };
}

// 候选项：在线的其他人 + @所有人（名字去重）
function buildMentionCandidates(query) {
    const q = query.trim().toLowerCase();
    const seen = new Set();
    const list = [];
    rosterData.forEach(r => {
        if (!r.name || r.name === userName) return;
        if (seen.has(r.name)) return;
        if (q && !r.name.toLowerCase().includes(q)) return;
        seen.add(r.name);
        list.push({ name: r.name, role: r.role, color: r.color, online: r.online !== false, isAll: false });
    });
    if (!q || MENTION_ALL.includes(q) || 'everyone'.startsWith(q)) {
        list.push({ name: MENTION_ALL, role: null, color: null, isAll: true });
    }
    // ai 固定排在最后：它不是「发给谁」，而是把后面的话交给掷骰识别。
    // DM 和没有同名角色卡的人用不了，就不列出来
    if ((!q || MENTION_AI.startsWith(q)) &&
        window.VoiceRoll && VoiceRoll.canRollFromText()) {
        list.push({ name: MENTION_AI, role: null, color: null, isAi: true });
    }
    return list;
}

function renderMentionPopup() {
    if (!mentionCtx) return;
    const { popup, items, index } = mentionCtx;
    let html = '<div class="mention-popup-title">建议</div>';
    items.forEach((item, i) => {
        const active = i === index ? ' active' : '';
        const avatar = item.isAll
            ? '<div class="mention-avatar" style="background: #5f6368;">@</div>'
            : item.isAi
                ? '<div class="mention-avatar" style="background: #8e44ad;">🎲</div>'
                : avatarHtml(item.name, item.role, 'mention-avatar');
        let sub;
        if (item.isAi) sub = '说出要投的检定，AI 帮你算调整值';
        else if (item.isAll) sub = '通知聊天中的所有人';
        else if (item.online === false) sub = '离线 · 重连后送达';
        else sub = (item.role === 'DM' ? 'DM（地下城主）' : '玩家 · 私聊');
        const offline = (!item.isAll && item.online === false) ? ' offline' : '';
        html += `<div class="mention-item${active}${offline}" data-index="${i}">` +
                avatar +
                '<div class="mention-meta">' +
                    `<div class="mention-name">${escapeHtml(item.name)}</div>` +
                    `<div class="mention-sub">${sub}</div>` +
                '</div></div>';
    });
    popup.innerHTML = html;
    // mousedown 上处理并阻止默认行为，避免输入框失焦
    popup.onmousedown = (e) => {
        const itemEl = e.target.closest('.mention-item');
        if (!itemEl) return;
        e.preventDefault();
        mentionCtx.index = parseInt(itemEl.dataset.index, 10);
        applyMention();
    };
}

function openMentionPopup(input, popup, start, query) {
    const items = buildMentionCandidates(query);
    if (items.length === 0) { closeMentionPopup(); return; }
    mentionCtx = { input, popup, start, items, index: 0 };
    renderMentionPopup();
    popup.classList.add('open');
}

function closeMentionPopup() {
    if (mentionCtx) {
        mentionCtx.popup.classList.remove('open');
        mentionCtx.popup.onmousedown = null;
    }
    mentionCtx = null;
}

function moveMentionSelection(delta) {
    if (!mentionCtx) return;
    const n = mentionCtx.items.length;
    mentionCtx.index = (mentionCtx.index + delta + n) % n;
    renderMentionPopup();
    const activeEl = mentionCtx.popup.querySelector('.mention-item.active');
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
}

// 用选中的名字替换掉正在输入的 @片段
function applyMention() {
    if (!mentionCtx) return;
    const { input, start, items, index } = mentionCtx;
    const item = items[index];
    if (!item) { closeMentionPopup(); return; }
    const caret = input.selectionStart;
    const before = input.value.slice(0, start);
    const after = input.value.slice(caret);
    const inserted = '@' + item.name + ' ';
    input.value = before + inserted + after;
    const pos = before.length + inserted.length;
    closeMentionPopup();
    input.focus();
    input.setSelectionRange(pos, pos);
}

function onChatInput(e) {
    const input = e.target;
    const popup = document.getElementById('mention-popup-panel');
    const hit = getMentionQuery(input);
    if (!hit) { closeMentionPopup(); return; }
    openMentionPopup(input, popup, hit.start, hit.query);
}

// 根据正文里的 @ 决定私聊目标；@所有人 视为公开消息
function resolvePrivateTarget(message) {
    if (message.includes('@' + MENTION_ALL)) return null;
    if (parseAiMention(message) !== null) return null;   // @ai 不是收件人
    const names = rosterData
        .map(r => r.name)
        .filter(n => n && n !== userName)
        .sort((a, b) => b.length - a.length);   // 长名字优先，避免前缀误匹配
    for (const name of names) {
        if (message.includes('@' + name)) return name;
    }
    return null;
}

// 取出「@ai 后面那句话」；不是 @ai 开头就返回 null。
// 只认开头：句中的 @ai 更可能是在跟人聊 AI，不该被当成掷骰指令
function parseAiMention(message) {
    const m = message.match(/^@ai\b[\s,，:：]*([\s\S]*)$/i);
    return m ? m[1].trim() : null;
}

function sendChat(inputEl) {
    const input = inputEl || document.getElementById('chat-panel-input');
    const message = input.value.trim();
    if (!message) return;
    pushChatInputHistory(message);
    input.value = '';
    closeMentionPopup();

    // @ai：不发聊天，交给掷骰识别（和语音同一条链路，只是跳过 ASR）
    const aiText = parseAiMention(message);
    if (aiText !== null) {
        if (window.VoiceRoll) VoiceRoll.rollFromText(aiText);
        return;
    }

    const diceMatch = message.match(/^\/(\d+)?d(\d+)([+-]\d+)?$/i);
    if (diceMatch) {
        const count = parseInt(diceMatch[1] || '1');
        const sides = parseInt(diceMatch[2]);
        const modifier = diceMatch[3] ? parseInt(diceMatch[3]) : 0;
        rollDiceFromChat(count, sides, modifier, message.slice(1));
        return;
    }
    socket.emit('chat:message', { message, to: resolvePrivateTarget(message) });
}

// --- 聊天面板（统一走浮动窗口管理）---
function openChatPanel() {
    showPanel('panel-chat');
    scrollChatToBottom();
    document.getElementById('chat-panel-input').focus();
}

function closeChatPanel() {
    closeMentionPopup();
    hidePanel('panel-chat');
}

function rollDiceFromChat(count, sides, modifier, expr) {
    const rolls = [];
    for (let i = 0; i < count; i++) rolls.push(Math.floor(Math.random() * sides) + 1);
    const total = rolls.reduce((a, b) => a + b, 0) + modifier;
    socket.emit('dice:roll', { sides, result: total, rolls, modifier, count, expr });
}

// --- 输入框历史（上下箭头调出发过的内容，跟终端一样）---
// 常用场景是重复投骰：投过一次 /d20 之后按上箭头 + 回车就行
const CHAT_INPUT_HISTORY_MAX = 50;
const chatInputHistory = [];   // 最新的在末尾
let chatHistoryIndex = -1;     // -1 = 没在翻历史，正在编辑草稿
let chatHistoryDraft = '';     // 开始翻之前手上那条没发出去的内容

// 存在 sessionStorage 里，刷新页面（常有，为了拿新版本）不会丢。
// 按名字分桶，和浮动窗口布局一样——这里没有账号，名字就是身份
function chatInputHistoryKey() {
    return 'chatInputHistory:' + (userName || '');
}

// 隐私模式 / 禁用站点数据时读写都可能抛，失败就退回纯内存，不该拖垮聊天
function loadChatInputHistory() {
    try {
        const arr = JSON.parse(sessionStorage.getItem(chatInputHistoryKey()) || '[]');
        if (!Array.isArray(arr)) return;
        arr.filter(t => typeof t === 'string' && t)
           .slice(-CHAT_INPUT_HISTORY_MAX)
           .forEach(t => chatInputHistory.push(t));
    } catch (err) {
        console.error('读取聊天输入历史失败:', err);
    }
}

function saveChatInputHistory() {
    try {
        sessionStorage.setItem(chatInputHistoryKey(), JSON.stringify(chatInputHistory));
    } catch (err) {
        console.error('保存聊天输入历史失败:', err);
    }
}

loadChatInputHistory();

function pushChatInputHistory(text) {
    // 连续重复的不占两格，跟 shell 一样
    if (chatInputHistory[chatInputHistory.length - 1] !== text) {
        chatInputHistory.push(text);
        if (chatInputHistory.length > CHAT_INPUT_HISTORY_MAX) chatInputHistory.shift();
        saveChatInputHistory();
    }
    chatHistoryIndex = -1;
    chatHistoryDraft = '';
}

function setChatInputValue(input, value) {
    input.value = value;
    // 赋值后光标默认停在开头，挪到末尾才能接着打
    input.setSelectionRange(value.length, value.length);
    closeMentionPopup();
}

// dir = -1 往更早翻，+1 往更近翻
function recallChatInputHistory(input, dir) {
    if (chatInputHistory.length === 0) return;

    if (chatHistoryIndex === -1) {
        if (dir > 0) return;                       // 没在翻历史，按下箭头不做事
        chatHistoryDraft = input.value;            // 先把草稿收好
        chatHistoryIndex = chatInputHistory.length - 1;
    } else {
        const next = chatHistoryIndex + dir;
        if (next < 0) return;                      // 已经是最早一条，停在这
        if (next >= chatInputHistory.length) {     // 翻过最新一条，回到草稿
            chatHistoryIndex = -1;
            setChatInputValue(input, chatHistoryDraft);
            return;
        }
        chatHistoryIndex = next;
    }
    setChatInputValue(input, chatInputHistory[chatHistoryIndex]);
}

function handleChatKeypress(e) {
    // 输入法组字中的回车只是把字（中文输入法下打英文时是字母）上屏，不是发送。
    // keyCode 229 是部分浏览器在组字期间的同义写法
    if (e.isComposing || e.keyCode === 229) return;
    // 建议框打开时，方向键/回车/Tab/Esc 归建议框使用
    if (mentionCtx && mentionCtx.input === e.target) {
        if (e.key === 'ArrowDown') { e.preventDefault(); moveMentionSelection(1); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); moveMentionSelection(-1); return; }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); applyMention(); return; }
        if (e.key === 'Escape') { e.preventDefault(); closeMentionPopup(); return; }
    }
    // 单行输入框里上下箭头本来只是把光标挪到首尾，让给历史更有用
    if (e.key === 'ArrowUp')   { e.preventDefault(); recallChatInputHistory(e.target, -1); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); recallChatInputHistory(e.target,  1); return; }
    if (e.key === 'Enter') sendChat(e.target);
}

socket.on('dice:result', (data) => {
    addDiceMessage(data);
});

socket.on('chat:message', (data) => {
    addChatMessage(data);
});

// 在线名单同步：@建议框、头像颜色都依赖它
socket.on('roster:sync', (roster) => {
    rosterData = Array.isArray(roster) ? roster : [];
    applyRosterPresence();
    if (mentionCtx) {
        const hit = getMentionQuery(mentionCtx.input);
        if (hit) {
            openMentionPopup(mentionCtx.input, mentionCtx.popup, hit.start, hit.query);
        } else {
            closeMentionPopup();
        }
    }
    rerenderChat();
});

socket.on('chat:error', (message) => {
    addSystemMessage(message);
});

socket.on('chat:notice', (message) => {
    addSystemMessage(message);
});
