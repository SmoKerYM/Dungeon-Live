/*
 * 战斗轮（前端）：聊天室顶部的「战斗中」banner + 战斗期间的聊天背景。
 *
 * 负责：渲染 banner（DM 版：设置怪物 AC、「让玩家知道怪物AC」开关、✕ 结束；玩家版：只读），
 *       切换聊天窗的战斗配色，战斗开始 / 结束时在聊天里插一条系统提示。
 * 不负责：口令识别与命中判定（服务端 lib/combat/）、骰子卡片上的命中 / 未命中（public/game/dice-card.js 的 buildDiceCard）。
 *
 * 谁引入：game.html 引入本文件，public/game/main.js 调 Combat.init(...)；joinSuccess（public/game/session.js）时调 Combat.sync(data.combat)。
 * 依赖：init 传进来的 { socket, panelEl, isDM, escapeHtml, addSystemMessage }。
 */
(function () {
    'use strict';

    let ctx = null;
    let banner = null;
    let view = null;   // 最近一次 combat:sync / joinSuccess：{ active, ac, acSet, revealAc }
    let acTimer = null;
    const AC_SYNC_DELAY_MS = 200;

    /**
     * @param {object} opts
     * @param {object} opts.socket
     * @param {HTMLElement} opts.panelEl 聊天窗（#panel-chat），banner 插在它的标题栏下面
     * @param {HTMLElement} [opts.railBtn] 底栏的「战斗」按钮（仅 DM），战斗中标红
     * @param {boolean} opts.isDM
     * @param {(s: string) => string} opts.escapeHtml
     * @param {(msg: string) => void} opts.addSystemMessage 在聊天里插一条系统提示
     */
    function init(opts) {
        ctx = opts;
        banner = document.createElement('div');
        banner.id = 'combat-banner';
        const header = ctx.panelEl.querySelector('.float-panel-header');
        header.insertAdjacentElement('afterend', banner);

        // 事件委托：banner 每次 sync 都重画，监听器挂在外层就不用反复绑
        banner.addEventListener('click', (e) => {
            if (e.target.closest('.combat-end')) ctx.socket.emit('combat:end');
        });
        // 没有「设置」按钮：改完 AC 停 0.2 秒自动同步给玩家
        banner.addEventListener('input', (e) => {
            if (!e.target.classList.contains('combat-ac-input')) return;
            clearTimeout(acTimer);
            acTimer = setTimeout(submitAc, AC_SYNC_DELAY_MS);
        });
        banner.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target.classList.contains('combat-ac-input')) e.target.blur();
        });
        // 输入期间 render() 会跳过重画，失焦后补画一次（期间可能有别的变化，比如语音改了 AC）
        banner.addEventListener('focusout', (e) => {
            if (e.target.classList.contains('combat-ac-input')) setTimeout(render, 0);
        });
        banner.addEventListener('change', (e) => {
            if (e.target.classList.contains('combat-reveal')) {
                ctx.socket.emit('combat:setReveal', { reveal: e.target.checked });
            }
        });

        ctx.socket.on('combat:sync', sync);
    }

    function submitAc() {
        const input = banner.querySelector('.combat-ac-input');
        const ac = parseInt(input && input.value, 10);
        // 清空输入框不算修改；数值和现在一样也不发
        if (!Number.isInteger(ac) || (view && ac === view.ac)) return;
        ctx.socket.emit('combat:setAc', { ac });
    }

    /**
     * 套用一份战斗状态（combat:sync 或 joinSuccess 的 combat）。
     * @param {{active: boolean, ac: number|null, acSet: boolean, revealAc: boolean}} next
     */
    function sync(next) {
        if (!ctx || !next) return;
        const prev = view;
        view = next;
        // 首次（joinSuccess）不提示：刷新页面不该刷出一条「战斗开始」
        if (prev && prev.active !== next.active) {
            ctx.addSystemMessage(next.active ? '⚔️ 战斗开始' : '🕊️ 战斗结束');
        }
        ctx.panelEl.classList.toggle('in-combat', !!next.active);
        if (ctx.railBtn) ctx.railBtn.classList.toggle('active', !!next.active);
        render();
    }

    function render() {
        if (!view || !view.active) {
            banner.innerHTML = '';
            banner.className = '';
            return;
        }
        // DM 正在输入 AC 时别把输入框重画掉（别的事件也会触发 sync）
        const typing = document.activeElement && document.activeElement.classList.contains('combat-ac-input');
        if (typing) return;

        const esc = ctx.escapeHtml;
        banner.className = 'combat-banner';
        let body;
        if (ctx.isDM) {
            // ⚔️ 战斗中 AC[  ] ☐告知玩家 ✕ ——还没设 AC 时输入框闪烁提醒
            const needAc = view.ac === null;
            body =
                '<span class="combat-ac-wrap">AC' +
                    `<input type="number" class="combat-ac-input${needAc ? ' need' : ''}" min="1" max="40" ` +
                        `value="${needAc ? '' : esc(String(view.ac))}" placeholder="?">` +
                '</span>' +
                '<label class="combat-reveal-wrap">' +
                    `<input type="checkbox" class="combat-reveal"${view.revealAc ? ' checked' : ''}>` +
                    '告知玩家</label>' +
                '<button type="button" class="combat-end" title="结束战斗">✕</button>';
        } else {
            // 玩家：公开了才显示「AC 15」，没公开就只有「⚔️ 战斗中」
            body = view.ac !== null ? `<span class="combat-ac-wrap">AC ${esc(String(view.ac))}</span>` : '';
        }
        banner.innerHTML = '<span class="combat-title">⚔️ 战斗中</span>' + body;
    }

    /** 现在是不是在战斗轮里（底栏「战斗」按钮据此决定是开战还是结束） */
    function isActive() {
        return !!(view && view.active);
    }

    window.Combat = { init, sync, isActive };
})();
