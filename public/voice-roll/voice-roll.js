/*
 * 语音掷骰前端主体。
 *
 * 负责：识别结果的预览卡片（转写原文、标签、表达式）、自动确认倒计时、
 *       确认/取消按钮、错误提示、麦克风按钮与录音采集，
 *       以及聊天框 @ai 打字掷骰的入口（rollFromText，不经过 ASR，后续流程完全一致）。
 * 不负责：骰子结果的渲染——结果仍然走主界面现有的
 *         socket.on('dice:result')（chat.js）→ addDiceMessage → buildDiceCard（dice-card.js），
 *         保证语音投和手打投在聊天里长得一样、历史回放也一致。
 *
 * 谁引入：game.html 引入本文件，public/game/main.js 调用 VoiceRoll.init({...})。
 * 依赖：init 传进来的 { socket, mountEl, isDM, getMyCharacter, escapeHtml }。
 *       不偷用 game.html 的全局变量——依赖关系要一眼可见。
 *
 * 用到的 socket 事件：
 *   voice:start / voice:chunk / voice:stop / voice:cancel（→S，录音）
 *   voice:text（→S，调试用）、voice:confirm（→S，带「对抗超自然生物」的勾选）
 *   voice:intent（←S，只发给说话者）、voice:error（←S）、voice:partial（←S）
 */
(function () {
    'use strict';

    /** 高置信度时自动掷骰前给玩家的反悔时间（用户已拍板 1.5 秒） */
    const AUTO_CONFIRM_MS = 1500;
    /** 预览卡片无人理会时自动消失的时间 */
    const PREVIEW_TTL_MS = 30000;
    /** 错误提示停留的时间 */
    const ERROR_TTL_MS = 5000;
    /** 单次录音最长 8 秒，到点自动松手（服务端也按字节数兜了一道） */
    const MAX_RECORD_MS = 8000;

    let ctx = null;             // init 传进来的依赖
    let current = null;         // { intentId, el, timers: [] } 当前这张预览卡片
    let micBtn = null;          // 麦克风按钮
    let partialEl = null;       // 录音中显示实时转写的小条
    let rec = null;             // 录音中的资源 { stream, audioCtx, node, source, timer }
    let starting = false;       // getUserMedia 还没回来（这期间松手要能取消）

    /**
     * 初始化。由 public/game/main.js 调用一次。
     *
     * @param {object} opts
     * @param {object} opts.socket          已连接的 socket.io 客户端
     * @param {HTMLElement} opts.mountEl     挂载点（聊天输入框旁的空容器）
     * @param {boolean} opts.isDM            DM 没有角色卡：他的语音 / @ai 是战斗轮口令（服务端分流）
     * @param {() => object|null} opts.getMyCharacter 取「与自己同名的那张角色卡」的 getter；
     *        必须是 getter，因为 myCharacter 会在运行中被重新赋值
     * @param {() => boolean} opts.getEnabled 服务端有没有配 ASR key（joinSuccess 的 voiceRollEnabled）；
     *        同样用 getter，因为 init 时 joinSuccess 还没回来
     * @param {(s: string) => string} opts.escapeHtml 复用 public/game/core.js 的转义函数
     */
    function init(opts) {
        ctx = opts;
        if (!ctx || !ctx.socket || !ctx.mountEl) {
            console.error('VoiceRoll.init 缺少 socket 或 mountEl');
            return;
        }

        buildMicButton();

        // voice:intent（Server → Client）只发给说话者本人
        ctx.socket.on('voice:intent', (data) => { hidePartial(); showPreview(data); });
        // voice:error（Server → Client）中文提示，给用户看
        ctx.socket.on('voice:error', (data) => {
            // 服务端在录音途中报错（限流、没配 key、识别失败）时不能继续占着麦克风
            if (rec || starting) teardownRecording();
            hidePartial();
            showError(data && data.message);
        });
        // voice:info（Server → Client）DM 口令的执行回执（「怪物 AC 设为 15」）
        ctx.socket.on('voice:info', (data) => {
            if (rec || starting) teardownRecording();
            hidePartial();
            showError(data && data.message, true);
        });
        // voice:partial（Server → Client）边说边出的中间结果
        ctx.socket.on('voice:partial', (data) => showPartial(data && data.text));

        refreshAvailability();
    }

    /** 建麦克风按钮（按住说话、松开发送；移动端用 pointer 事件支持触屏长按） */
    function buildMicButton() {
        micBtn = document.createElement('button');
        micBtn.type = 'button';
        micBtn.id = 'vr-mic';
        micBtn.className = 'vr-mic';
        micBtn.innerHTML = '<span class="vr-mic-icon">🎤</span>';

        micBtn.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            if (micBtn.disabled) return;
            // 捕获指针：手指/鼠标滑出按钮范围也还能收到 pointerup，不会漏掉松手
            try { micBtn.setPointerCapture(e.pointerId); } catch { /* 不支持就算了 */ }
            startRecording();
        });
        const release = () => stopRecording();
        micBtn.addEventListener('pointerup', release);
        micBtn.addEventListener('pointercancel', () => abortRecording());
        // 按住时别弹出右键菜单/选中文字
        micBtn.addEventListener('contextmenu', e => e.preventDefault());

        ctx.mountEl.appendChild(micBtn);
    }

    /**
     * 刷新麦克风按钮的可用状态。DM、没有同名角色卡、服务端没配 ASR key 时禁用。
     * game.html 在 myCharacter 变化（角色卡载入 / 未找到）之后要调一次。
     */
    function refreshAvailability() {
        if (!micBtn || !ctx) return;
        // 麦克风还多一个条件：服务端得配了 ASR key。打字入口不需要 ASR
        const reason = textRollReason() ||
            (ctx.getEnabled && !ctx.getEnabled() ? '服务端未配置语音识别' : '');

        micBtn.disabled = !!reason;
        micBtn.title = reason || (ctx.isDM
            ? '按住说话：战斗开始 / 怪物 AC 15 / 公开 AC / 结束战斗'
            : '按住说话：说出你要做的检定');
    }

    /**
     * 打字掷骰（聊天框 @ai）不可用的原因，可用时返回空串。
     * 和麦克风的区别：不需要 ASR key，因为这条路根本不经过语音识别。
     * @returns {string}
     */
    function textRollReason() {
        if (!ctx) return '语音掷骰未初始化';
        if (ctx.isDM) return '';   // DM 走战斗轮口令，不需要角色卡
        if (ctx.getMyCharacter && !ctx.getMyCharacter()) return '未找到与你同名的角色卡';
        return '';
    }

    /**
     * 聊天框里 @ai 能不能用。game.html 用它决定 @ 建议框里要不要列出 ai 这一项。
     * @returns {boolean}
     */
    function canRollFromText() {
        return !textRollReason();
    }

    /**
     * 把一段玩家**打出来**的文本送进掷骰流程（跳过 ASR，其余与语音完全一致：
     * 规则判定 → 判不出来走 AI → 预览卡片 → 确认后服务端掷骰）。
     *
     * @param {string} text 玩家在 @ai 后面写的内容，例如「带优势的隐匿」
     * @returns {boolean} 是否真的发出去了（不可用或空文本时返回 false 并给出提示）
     */
    function rollFromText(text) {
        if (!ctx) return false;
        const reason = textRollReason();
        if (reason) { showError(reason); return false; }

        const content = String(text || '').trim();
        if (!content) {
            showError(ctx.isDM
                ? '@ai 后面写上口令，例如「@ai 战斗开始」「@ai 怪物 AC 15」'
                : '@ai 后面写上要投什么，例如「@ai 带优势的隐匿」');
            return false;
        }
        ctx.socket.emit('voice:text', { text: content, via: 'text' });
        return true;
    }

    /** 关掉当前预览卡片并清掉它的定时器 */
    function dismiss() {
        if (!current) return;
        current.timers.forEach(clearTimeout);
        if (current.el && current.el.parentNode) current.el.parentNode.removeChild(current.el);
        current = null;
    }

    /**
     * 渲染一张识别结果预览卡片。
     * autoConfirm 为 true 时进度条走完自动发 voice:confirm，期间随时可取消；
     * 为 false 时必须点「掷骰」——听错后投出去的骰子是公开的，重投伤桌上信任。
     *
     * @param {{intentId: string, transcript: string, label: string, expr: string,
     *          modifier: number, source: string, confidence: number, autoConfirm: boolean,
     *          intent: {advantage: string}}} data voice:intent 的 payload
     */
    function showPreview(data) {
        if (!ctx || !data || !data.intentId) return;
        dismiss();

        const esc = ctx.escapeHtml || (s => String(s));
        const adv = data.intent && data.intent.advantage;
        const advWord = adv === 'advantage' ? '（两次取高）'
            : (adv === 'disadvantage' ? '（两次取低）' : '');

        const dmg = data.damage || null;
        const canToggle = !!(dmg && dmg.available && dmg.canToggleSupernatural);
        // 提示语分三种：要勾选的、没听清要人工确认的、马上自动投的
        const hint = canToggle ? '确认是不是超自然生物'
            : (data.autoConfirm ? '即将自动掷骰' : '没太听清，确认一下');

        const el = document.createElement('div');
        el.className = 'vr-preview' + (data.autoConfirm ? '' : ' vr-unsure');
        el.innerHTML =
            (data.transcript ? `<div class="vr-preview-transcript">「${esc(data.transcript)}」</div>` : '') +
            '<div class="vr-preview-main">' +
                `<span class="vr-preview-label">${esc(data.label || '')}</span>` +
                `<span class="vr-preview-expr">${esc((data.expr || 'd20') + advWord)}</span>` +
            '</div>' +
            damageHtml(dmg, esc) +
            '<div class="vr-preview-actions">' +
                `<span class="vr-preview-hint">${hint}</span>` +
                '<button type="button" class="vr-btn vr-cancel">取消</button>' +
                '<button type="button" class="vr-btn vr-btn-primary vr-confirm">掷骰</button>' +
            '</div>' +
            (data.autoConfirm
                ? `<div class="vr-progress"><i style="animation-duration:${AUTO_CONFIRM_MS}ms"></i></div>`
                : '');

        ctx.mountEl.appendChild(el);
        current = { intentId: data.intentId, el, timers: [] };

        // 勾「对抗超自然生物」当场换掉骰子（2d6 → 4d6），别让玩家勾完还要猜投的是什么
        const sup = el.querySelector('.vr-supernatural');
        if (sup && dmg) {
            const exprEl = el.querySelector('.vr-damage-expr');
            const syncExpr = () => {
                exprEl.textContent = sup.checked
                    ? `${dmg.supernaturalLabel} ${dmg.supernaturalExpr}`
                    : `${dmg.label} ${dmg.expr}`;
            };
            sup.addEventListener('change', syncExpr);
            syncExpr();   // 口述提到鬼怪恶魔时服务端已预勾，一打开就要显示 4d6
        }

        el.querySelector('.vr-confirm').addEventListener('click', () => confirmRoll(data.intentId));
        el.querySelector('.vr-cancel').addEventListener('click', () => cancelRoll(data.intentId));

        if (data.autoConfirm) {
            current.timers.push(setTimeout(() => confirmRoll(data.intentId), AUTO_CONFIRM_MS));
        }
        // 没人理会就自己消失，别一直挂在输入框上方（服务端那边 30 秒也会过期）
        current.timers.push(setTimeout(() => {
            if (current && current.intentId === data.intentId) cancelRoll(data.intentId);
        }, PREVIEW_TTL_MS));
    }

    /**
     * 预览卡片里伤害那一行。判不出武器时写清缺了什么信息——
     * 玩家补一句「用刀」再说一次就能投出伤害，什么都不显示的话他不会知道。
     *
     * @param {object|null} dmg voice:intent 的 damage 字段
     * @param {(s: string) => string} esc 转义函数
     * @returns {string}
     */
    function damageHtml(dmg, esc) {
        if (!dmg) return '';
        if (!dmg.available) {
            return `<div class="vr-preview-damage vr-damage-skip">伤害：${esc(dmg.note || '没投')}</div>`;
        }
        const toggle = dmg.canToggleSupernatural
            ? '<label class="vr-damage-toggle">' +
              `<input type="checkbox" class="vr-supernatural"${dmg.supernaturalGuess ? ' checked' : ''}>` +
              '对抗超自然生物</label>'
            : '';
        return '<div class="vr-preview-damage">伤害 ' +
            `<span class="vr-damage-expr">${esc(dmg.label)} ${esc(dmg.expr)}</span>${toggle}</div>`;
    }

    /** 确认掷骰：voice:confirm（Client → Server）{ intentId, supernatural } */
    function confirmRoll(intentId) {
        if (!current || current.intentId !== intentId) return;
        // 勾选框在卡片里，dismiss() 之后就没了，先读出来
        const sup = current.el && current.el.querySelector('.vr-supernatural');
        const supernatural = !!(sup && sup.checked);
        dismiss();
        ctx.socket.emit('voice:confirm', { intentId, supernatural });
    }

    /** 放弃本次识别结果：voice:cancel（Client → Server）{ intentId } */
    function cancelRoll(intentId) {
        if (!current || current.intentId !== intentId) return;
        dismiss();
        ctx.socket.emit('voice:cancel', { intentId });
    }

    /**
     * 显示一条中文提示（没听清是哪项豁免 / 没听懂 / 没有同名角色卡）。
     * @param {string} message
     * @param {boolean} [isInfo] true = 成功回执（绿色），不是错误
     */
    function showError(message, isInfo) {
        if (!ctx || !message) return;
        dismiss();

        const esc = ctx.escapeHtml || (s => String(s));
        const el = document.createElement('div');
        el.className = 'vr-preview vr-error' + (isInfo ? ' vr-info' : '');
        el.innerHTML =
            `<div class="vr-preview-error-text">${esc(message)}</div>`;
        ctx.mountEl.appendChild(el);

        current = { intentId: null, el, timers: [] };
        current.timers.push(setTimeout(dismiss, ERROR_TTL_MS));
    }

    // ===== 录音 =====

    /**
     * 开始录音：拿麦克风 → AudioWorklet 降采样到 16kHz PCM16 → 每帧发 voice:chunk。
     * getUserMedia 需要 HTTPS 或 localhost；权限被拒时给中文提示。
     */
    async function startRecording() {
        if (rec || starting) return;
        starting = true;
        dismiss();

        let stream;
        try {
            stream = await navigator.mediaDevices.getUserMedia({
                audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
            });
        } catch (err) {
            starting = false;
            showError(err && err.name === 'NotAllowedError'
                ? '没有麦克风权限，请在浏览器里允许后再试'
                : '打不开麦克风，请检查设备');
            return;
        }

        // 松手比授权还快：把刚拿到的流关掉，什么都不发
        if (!starting) {
            stream.getTracks().forEach(t => t.stop());
            return;
        }

        try {
            const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            await audioCtx.audioWorklet.addModule('/voice-roll/pcm-worklet.js');
            if (!starting) {   // 加载期间松手了
                stream.getTracks().forEach(t => t.stop());
                audioCtx.close();
                return;
            }

            const source = audioCtx.createMediaStreamSource(stream);
            const node = new AudioWorkletNode(audioCtx, 'pcm-worklet');
            node.port.onmessage = (e) => {
                if (!rec || !e.data) return;
                ctx.socket.emit('voice:chunk', e.data.frame);
                setMicLevel(e.data.peak);
            };
            source.connect(node);
            // 不接到 destination：接了会把自己的声音播出来，形成回声

            ctx.socket.emit('voice:start');
            rec = {
                stream, audioCtx, node, source,
                // 到 8 秒自动松手，和服务端的上限对齐
                timer: setTimeout(() => stopRecording(), MAX_RECORD_MS)
            };
            starting = false;
            micBtn.classList.add('recording');
            showPartial('正在听…');
        } catch (err) {
            starting = false;
            console.error('语音掷骰：采集初始化失败', err);
            stream.getTracks().forEach(t => t.stop());
            showError('录音初始化失败，请刷新页面再试');
        }
    }

    /** 释放采集资源（麦克风指示灯要立刻灭掉，别让玩家以为还在录） */
    function teardownRecording() {
        starting = false;
        if (!rec) return;
        clearTimeout(rec.timer);
        try { rec.node.port.onmessage = null; rec.node.disconnect(); rec.source.disconnect(); } catch { /* 忽略 */ }
        try { rec.stream.getTracks().forEach(t => t.stop()); } catch { /* 忽略 */ }
        try { rec.audioCtx.close(); } catch { /* 忽略 */ }
        rec = null;
        if (micBtn) { micBtn.classList.remove('recording'); micBtn.style.removeProperty('--vr-level'); }
    }

    /** 松手：音频发完了，等服务端的识别结果 */
    function stopRecording() {
        if (starting && !rec) { starting = false; return; }   // 还没真正开始就松手了
        if (!rec) return;
        teardownRecording();
        ctx.socket.emit('voice:stop');
        showPartial('识别中…');
    }

    /** 中途放弃（指针被系统取消等），什么都不投 */
    function abortRecording() {
        if (!rec && !starting) return;
        teardownRecording();
        ctx.socket.emit('voice:cancel', {});
        hidePartial();
    }

    /** 按音量给按钮一点波纹反馈 */
    function setMicLevel(peak) {
        if (!micBtn) return;
        const level = Math.min(1, (peak || 0) * 3);
        micBtn.style.setProperty('--vr-level', level.toFixed(2));
    }

    /**
     * 录音中的实时转写条（只有自己看得到）。
     * @param {string} text
     */
    function showPartial(text) {
        if (!ctx || !text) return;
        if (!partialEl) {
            partialEl = document.createElement('div');
            partialEl.className = 'vr-partial';
            ctx.mountEl.appendChild(partialEl);
        }
        partialEl.textContent = text;
    }

    /** 收起实时转写条 */
    function hidePartial() {
        if (partialEl && partialEl.parentNode) partialEl.parentNode.removeChild(partialEl);
        partialEl = null;
    }

    /**
     * 调试入口：跳过 ASR，直接把一段文本喂进完整流程（判意图 → 预览 → 确认 → 掷骰）。
     * 在浏览器控制台里敲 VoiceRoll.debugText('带优势的隐匿') 就能测。
     *
     * @param {string} text
     */
    function debugText(text) {
        if (!ctx) return;
        ctx.socket.emit('voice:text', { text: String(text || '') });
    }

    window.VoiceRoll = { init, debugText, refreshAvailability, rollFromText, canRollFromText };
})();
