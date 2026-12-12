/*
 * 战斗轮（前端）：聊天室顶部的「战斗中」banner + 战斗期间的聊天背景。
 *
 * 负责：渲染 banner（DM 版：设置怪物 AC、「让玩家知道怪物AC」开关、✕ 结束；玩家版：只读），
 *       切换聊天窗的战斗配色，战斗开始 / 结束时在聊天里插一条系统提示。
 * 不负责：口令识别与命中判定（服务端 lib/combat/）、骰子卡片上的命中 / 未命中（game.html 的 buildDiceCard）。
 *
 * 谁引入：game.html 在主 <script> 之后引入并调用 Combat.init(...)；joinSuccess 时调 Combat.sync(data.combat)。
 * 依赖：init 传进来的 { socket, panelEl, isDM, escapeHtml, addSystemMessage }。
 */
(function () {
    'use strict';

    let ctx = null;
    let banner = null;
    let view = null;   // 最近一次 combat:sync：{ active, ac, acSet, revealAc }

    /**
     * @param {object} opts
     * @param {object} opts.socket
     * @param {HTMLElement} opts.panelEl 聊天窗（#panel-chat），banner 插在它的标题栏下面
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
            if (e.target.closest('.combat-ac-set')) submitAc();
        });
        banner.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target.classList.contains('combat-ac-input')) submitAc();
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
        // 先失焦：render() 遇到正在输入的框会跳过重画，不失焦的话「让玩家知道」开关出不来
        if (input) input.blur();
        if (Number.isInteger(ac)) ctx.socket.emit('combat:setAc', { ac });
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
            const needAc = view.ac === null;
            body =
                `<span class="combat-ac-wrap${needAc ? ' need' : ''}">` +
                    (needAc ? '请设置怪物 AC' : '怪物 AC') +
                    `<input type="number" class="combat-ac-input" min="1" max="40" ` +
                        `value="${needAc ? '' : esc(String(view.ac))}" placeholder="AC">` +
                    '<button type="button" class="combat-ac-set">设置</button>' +
                '</span>' +
                (needAc ? '' :
                    '<label class="combat-reveal-wrap">' +
                        `<input type="checkbox" class="combat-reveal"${view.revealAc ? ' checked' : ''}>` +
                        '让玩家知道怪物AC</label>') +
                '<button type="button" class="combat-end" title="结束战斗">✕</button>';
        } else {
            const acText = view.ac !== null ? `怪物 AC ${esc(String(view.ac))}`
                : (view.acSet ? '怪物 AC 未公开' : '');
            body = acText ? `<span class="combat-ac-wrap">${acText}</span>` : '';
        }
        banner.innerHTML = '<span class="combat-title">⚔️ 战斗中</span>' + body;
    }

    window.Combat = { init, sync };
})();
