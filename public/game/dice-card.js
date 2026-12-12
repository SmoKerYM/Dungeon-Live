/*
 * 聊天里的骰子卡片（buildDiceCard）与 reaction（悬停 / 长按出表情条，Telegram 式一人一个）。
 * 明细行排版用 /shared/dice-card.js（和服务端同一份），伤害那一行由 damage-card.js 渲染。
 */

// 掷骰是游戏事件，不该和系统提示混在一起
// entry 可能带语音掷骰的额外字段：label（「带优势的察觉检定」）、
// advantage（normal/advantage/disadvantage）、kept（两颗骰里实际采用的那一颗）、
// modifierParts（命中投的逐项明细，含理由）、transcript + intentSource（识别原话与来源）
function buildDiceCard(entry) {
    const who = entry.role === 'DM' ? 'DM' : entry.name;
    const count = entry.count || 1;
    const modifier = entry.modifier || 0;
    const rolls = Array.isArray(entry.rolls) ? entry.rolls : [];
    const expr = entry.expr || ('d' + entry.sides);
    const advantage = entry.advantage || 'normal';
    const hasKept = typeof entry.kept === 'number';

    // 调整值部分：' + 5' / ' − 1' / ''
    const modPart = modifier === 0 ? ''
        : (modifier > 0 ? ' + ' + modifier : ' − ' + Math.abs(modifier));

    // 骰子那一段：优势/劣势是两颗取一颗，不能像普通多骰那样相加；
    // 被舍弃的那颗划掉变灰，一眼看得出用的是哪个
    let diceHtml = '';
    if (advantage !== 'normal' && rolls.length > 1 && hasKept) {
        const fn = advantage === 'advantage' ? 'max' : 'min';
        let dropped = false;
        const shown = rolls.map(r => {
            // 两颗相等时只把第一颗标成采用，另一颗照样划掉
            if (!dropped && r === entry.kept) {
                dropped = true;
                return `<span class="keep">${escapeHtml(String(r))}</span>`;
            }
            return `<span class="drop">${escapeHtml(String(r))}</span>`;
        });
        diceHtml = `${fn}(${shown.join(', ')})`;
    } else if (rolls.length === 1) {
        diceHtml = escapeHtml(String(rolls[0]));
    }

    // 命中投带 modifierParts：逐项展开并写出理由，任何人只看这张卡片就能复核这次掷骰。
    // 排版规则和服务端是同一份（shared/dice-card.js 的 formatBreakdown）
    const modParts = Array.isArray(entry.modifierParts) ? entry.modifierParts : null;
    let breakdownHtml = '';
    if (modParts && modParts.length && diceHtml) {
        breakdownHtml = DiceCardShared.formatBreakdown(diceHtml, modParts, entry.result, escapeHtml);
    } else if (advantage !== 'normal' && rolls.length > 1 && hasKept) {
        breakdownHtml = `${diceHtml}${escapeHtml(modPart)} = ${escapeHtml(String(entry.result))}`;
    } else if (rolls.length > 1 || (rolls.length && modifier !== 0)) {
        const sum = modifier < 0
            ? rolls.join(' + ') + ' − ' + Math.abs(modifier)
            : (modifier > 0 ? [...rolls.map(String), String(modifier)] : rolls.map(String)).join(' + ');
        breakdownHtml = escapeHtml(sum + ' = ' + entry.result);
    }

    // 识别原话 + 来源。掷骰本来就是当着全桌说出来的，公开原话没有隐私问题，
    // 而它能让所有人一眼看出是不是听错了
    const srcHtml = entry.transcript
        ? `<div class="dice-card-src">${entry.source === 'text' ? '来自输入' : '识别自'}：` +
          `「${escapeHtml(entry.transcript)}」· ` +
          `${entry.intentSource === 'llm' ? 'AI' : '规则'}</div>`
        : '';

    // 单颗 d20 的大成功/大失败值得一眼认出来。
    // 优势/劣势投两颗，算的是采用的那颗（kept），不是两颗之和
    let cls = '', flag = '';
    let raw = null;
    if (hasKept) raw = entry.kept;
    else if (count === 1 && rolls.length <= 1) raw = rolls.length ? rolls[0] : entry.result;
    if (entry.sides === 20 && raw !== null) {
        if (raw === 20) { cls = ' crit';   flag = '大成功'; }
        if (raw === 1)  { cls = ' fumble'; flag = '大失败'; }
    }

    const advWord = advantage === 'advantage' ? '（两次取高）'
        : (advantage === 'disadvantage' ? '（两次取低）' : '');
    const labelHtml = entry.label
        ? `<b class="dice-card-label">${escapeHtml(entry.label)}</b>：` : '';

    // 战斗轮：DM 设了怪物 AC 时命中投直接判命中 / 未命中。AC 未公开时玩家看不到数值
    const hc = entry.hitCheck;
    const missed = !!(hc && !hc.hit);
    if (missed) cls += ' miss';
    const hitHtml = hc
        ? ` <span class="dice-card-hit ${hc.hit ? 'hit' : 'miss'}">${hc.hit ? '命中' : '未命中'}` +
          (hc.ac !== null && hc.ac !== undefined
              ? `<small>（AC ${escapeHtml(String(hc.ac))}${hc.acHidden ? '·未公开' : ''}）</small>` : '') +
          '</span>'
        : '';

    const div = document.createElement('div');
    div.className = 'dice-card' + cls;
    if (entry.timestamp) div.title = fmtFull(entry.timestamp);
    div.innerHTML =
        avatarHtml(entry.name, entry.role, 'dice-card-avatar') +
        '<div class="dice-card-main">' +
            `<div class="dice-card-head">${labelHtml}<b>${escapeHtml(who)}</b> 投掷 ` +
            `${escapeHtml(expr + advWord)}` +
            (flag ? ` <span class="dice-card-flag">${flag}</span>` : '') + hitHtml + '</div>' +
            (breakdownHtml ? `<div class="dice-card-expr">${breakdownHtml}</div>` : '') +
            // 伤害骰那一行由 /game/damage-card.js 渲染（这里只留钩子）
            (window.DamageCard ? window.DamageCard.html(entry.damage, escapeHtml, { missed }) : '') +
            srcHtml +
        '</div>' +
        `<div class="dice-card-total">${escapeHtml(String(entry.result))}</div>`;
    return div;
}

// ===== 骰子卡片的 reaction =====
// 和服务端共用 shared/dice-card.js 那一份（服务端只认那里面的表情）
const DICE_REACTIONS = DiceCardShared.DICE_REACTIONS;

// 卡片下面那行「😂 2  🫳 1」；自己点过的高亮，悬停看是谁点的
function diceReactionsHtml(entry) {
    const reactions = entry.reactions || {};
    const canReact = !!entry.id;   // 自己的骰子也能点
    return DICE_REACTIONS.filter(r => (reactions[r.emoji] || []).length).map(r => {
        const who = reactions[r.emoji];
        const mine = who.includes(userName) ? ' mine' : '';
        return `<button type="button" class="dice-reaction${mine}"` +
            ` data-emoji="${escapeAttr(r.emoji)}" title="${escapeAttr(who.join('、'))}"` +
            (canReact ? '' : ' disabled') +
            `><span class="dice-reaction-emoji">${r.emoji}</span>` +
            `<span class="dice-reaction-count">${who.length}</span></button>`;
    }).join('');
}

// 外面套一层：卡片 + reaction 行 + 悬停浮出的表情条
function wrapDiceReactions(card, entry) {
    const wrap = document.createElement('div');
    wrap.className = 'dice-wrap';
    wrap.appendChild(card);
    const row = document.createElement('div');
    row.className = 'dice-reactions';
    row.innerHTML = diceReactionsHtml(entry);
    wrap.appendChild(row);
    if (!entry.id) return wrap;   // 老历史条目没有 id，点了服务端也认不出来
    wrap.dataset.diceId = entry.id;
    const picker = document.createElement('div');
    picker.className = 'dice-react-picker';
    picker.innerHTML = DICE_REACTIONS.map(r =>
        `<button type="button" data-emoji="${escapeAttr(r.emoji)}" title="${escapeAttr(r.title)}">${r.emoji}</button>`
    ).join('');
    // 浮在卡片内部最下面一行，所以挂在卡片上（卡片是 position: relative）
    card.appendChild(picker);
    wrap.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-emoji]');
        if (btn) {
            if (btn.disabled) return;
            // 点表情条里的或者别人已经点出来的都一样：服务端保证一人一个，再点同一个是取消
            socket.emit('dice:react', { id: entry.id, emoji: btn.dataset.emoji });
            wrap.classList.remove('picker-open');
            return;
        }
    });
    if (wrap.querySelector('.dice-react-picker')) bindLongPress(wrap);
    return wrap;
}

// iPad / iPhone 没有悬停：长按卡片打开表情条（和 Telegram 一样），点别处收起
const LONG_PRESS_MS = 450;
function bindLongPress(wrap) {
    let timer = null;
    const cancel = () => { clearTimeout(timer); timer = null; };
    wrap.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1 || e.target.closest('button[data-emoji]')) return;
        cancel();
        timer = setTimeout(() => {
            timer = null;
            closeDicePickers();
            wrap.classList.add('picker-open');
            if (navigator.vibrate) navigator.vibrate(10);   // iOS 不支持，安卓有个轻震
        }, LONG_PRESS_MS);
    }, { passive: true });
    // 手指一动就是在滚聊天记录，不是长按
    wrap.addEventListener('touchmove', cancel, { passive: true });
    wrap.addEventListener('touchend', cancel);
    wrap.addEventListener('touchcancel', cancel);
    // 长按时别弹系统菜单（安卓会弹 contextmenu）
    wrap.addEventListener('contextmenu', (e) => {
        if (matchMedia('(hover: none)').matches) e.preventDefault();
    });
}
function closeDicePickers(except) {
    chatPanelMessages.querySelectorAll('.dice-wrap.picker-open').forEach(w => {
        if (w !== except) w.classList.remove('picker-open');
    });
}
// 点表情条以外的地方收起（点表情本身由 wrap 的 click 处理）
document.addEventListener('touchstart', (e) => {
    closeDicePickers(e.target.closest('.dice-wrap.picker-open'));
}, { passive: true });

// dice:reactions（Server → Client）{ id, reactions }：只重画那一行，不整屏重渲染
socket.on('dice:reactions', ({ id, reactions }) => {
    const entry = chatLog.find(e => e.kind === 'dice' && e.id === id);
    if (!entry) return;
    entry.reactions = reactions || {};
    const row = chatPanelMessages.querySelector(`.dice-wrap[data-dice-id="${CSS.escape(id)}"] .dice-reactions`);
    if (row) row.innerHTML = diceReactionsHtml(entry);
});
