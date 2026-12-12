/*
 * 角色卡：面板内的编辑 / 保存 / 删除、专长、AI 一句话总结，以及右上角绑定自己那张卡的血条 HUD。
 * 加载时就会调 initCharacterUI() 生成豁免 / 技能列表（用的表在 /shared/dnd-tables.js）。
 */

// ===== 角色卡 AI 总结 =====
function setAiSummary(text, state) {
    const box = document.getElementById('char-ai-summary');
    const btn = document.getElementById('char-ai-refresh');
    document.getElementById('char-ai-text').textContent = text;
    box.classList.toggle('loading', state === 'loading');
    box.classList.toggle('error', state === 'error');
    btn.disabled = state === 'loading' || !currentCharacter;
}

// force=true 时跳过服务端缓存重新生成
function requestCharacterSummary(force) {
    if (!currentCharacter || !currentCharacter.name) return;
    setAiSummary('正在分析这个角色…', 'loading');
    socket.emit('character:summarize', { name: currentCharacter.name, force: !!force });
}

// 打开角色卡面板时才拉取列表（原先由 switchTab('character') 触发）
function onCharacterPanelOpen() {
    socket.emit('character:list');
    // Player 自动加载同名角色卡
    if (!isDM) socket.emit('character:load', { name: userName });
}

// ===== 右上角血条 HUD =====
// 绑定到「当前载入的角色卡」：玩家是自己（加入时自动载入），DM 是他在角色卡面板里打开的那张
let hpHudName = null;
// 血条只认「自己的角色卡」，和角色卡面板里正在查看的那张解耦——
// 否则玩家用下拉框翻别人的卡时，左上角会显示成别人的血
let myCharacter = null;
// 进场自动拉角色卡只为填血条，没有卡也不该弹提示
let silentCharLoad = false;
// 服务端配没配 ASR key（joinSuccess 里告知）；没配就禁用麦克风按钮
let voiceRollEnabled = false;
// 不可删除的角色卡（主要角色），由服务端下发；真正的拦截也在服务端
let protectedCharacters = [];

function renderHpHud(name, hp) {
    const hud = document.getElementById('hp-hud');
    // DM 没有自己的角色，血条对他没有意义
    if (isDM || !name || !hp || !Number.isFinite(hp.max)) {
        hud.classList.remove('show');
        hpHudName = null;
        return;
    }

    hpHudName = name;
    hud.classList.add('show');

    const max = Math.max(0, hp.max);
    const cur = Math.max(0, Math.min(hp.cur, max));
    const ratio = max > 0 ? cur / max : 0;

    document.getElementById('hp-bar-fill').style.width = (ratio * 100) + '%';
    document.getElementById('hp-bar-text').textContent = `${cur} / ${max}`;

    const wrap = document.getElementById('hp-bar-wrap');
    wrap.classList.toggle('warn', ratio > 0.25 && ratio <= 0.5);
    wrap.classList.toggle('danger', ratio <= 0.25);
    wrap.title = `${name}　点击修改当前血量 / 生命上限`;
}

// 把「自己那张卡」的血量同步到血条（DM 在 renderHpHud 里直接短路）
function syncHpHudFromCharacter() {
    if (myCharacter && myCharacter.hp) {
        renderHpHud(myCharacter.name, myCharacter.hp);
    } else {
        renderHpHud(null, null);
    }
}

function emitHpChange(cur, max) {
    if (!hpHudName) return;
    socket.emit('character:setHp', { name: hpHudName, cur, max });
}

// 加号 / 减号：只动当前血量，上限要点血条改
function stepHp(delta) {
    if (!myCharacter || !myCharacter.hp) return;
    const max = myCharacter.hp.max;
    const next = Math.max(0, Math.min(myCharacter.hp.cur + delta, max));
    if (next === myCharacter.hp.cur) return;
    emitHpChange(next, undefined);
}

function openHpEditor() {
    if (!myCharacter || !myCharacter.hp) return;
    document.getElementById('hp-bar-wrap').style.display = 'none';
    const box = document.getElementById('hp-bar-edit');
    box.classList.add('show');
    const curInput = document.getElementById('hp-edit-cur');
    const maxInput = document.getElementById('hp-edit-max');
    curInput.value = myCharacter.hp.cur;
    maxInput.value = myCharacter.hp.max;
    curInput.focus();
    curInput.select();
}

function closeHpEditor(commit) {
    const box = document.getElementById('hp-bar-edit');
    if (!box.classList.contains('show')) return;
    if (commit) {
        const cur = parseInt(document.getElementById('hp-edit-cur').value, 10);
        const max = parseInt(document.getElementById('hp-edit-max').value, 10);
        emitHpChange(Number.isFinite(cur) ? cur : undefined,
                     Number.isFinite(max) ? max : undefined);
    }
    box.classList.remove('show');
    document.getElementById('hp-bar-wrap').style.display = '';
}

function initHpHud() {
    document.getElementById('hp-bar-wrap').addEventListener('click', openHpEditor);
    document.getElementById('hp-minus').addEventListener('click', () => stepHp(-1));
    document.getElementById('hp-plus').addEventListener('click', () => stepHp(1));

    ['hp-edit-cur', 'hp-edit-max'].forEach(id => {
        const input = document.getElementById(id);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); closeHpEditor(true); }
            else if (e.key === 'Escape') { e.preventDefault(); closeHpEditor(false); }
        });
    });
    // 焦点离开整个编辑区才提交，免得在两个输入框之间切换时被收掉
    document.getElementById('hp-bar-edit').addEventListener('focusout', (e) => {
        if (e.relatedTarget && e.relatedTarget.closest('#hp-bar-edit')) return;
        closeHpEditor(true);
    });
}

// ========== 角色卡系统 ==========

// 技能→属性、技能 / 属性中文名：和服务端共用 shared/dnd-tables.js 那一份
const skillAttributeMap = DndTables.SKILL_ATTR;
const skillNames = DndTables.SKILL_CN;
const attrNames = DndTables.ATTR_CN;

// 属性对应 input ID
const attrInputIds = {
    strength: 'attr-str',
    dexterity: 'attr-dex',
    constitution: 'attr-con',
    intelligence: 'attr-int',
    wisdom: 'attr-wis',
    charisma: 'attr-cha'
};

// 当前角色卡数据
let currentCharacter = null;
let isCharEditMode = false;
let charToastTimeout = null;

// 显示角色卡 Toast
function showCharToast(message, isError = false) {
    const toast = document.getElementById('char-toast');
    if (charToastTimeout) clearTimeout(charToastTimeout);
    toast.textContent = message;
    toast.className = 'show' + (isError ? ' error' : '');
    charToastTimeout = setTimeout(() => {
        toast.classList.remove('show');
    }, 2000);
}

// 初始化豁免检定和技能列表
function initCharacterUI() {
    // 豁免检定
    const savesContainer = document.getElementById('saving-throws');
    savesContainer.innerHTML = '';
    ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma'].forEach(attr => {
        const row = document.createElement('div');
        row.className = 'save-row';
        row.innerHTML = `
                <input type="checkbox" class="char-checkbox save-checkbox" data-attr="${attr}" disabled onchange="onSavingThrowChange('${attr}', this.checked, this)">
                <span class="save-value" id="save-val-${attr}">0</span>
                <span class="save-name">${attrNames[attr]}</span>
            `;
        savesContainer.appendChild(row);
    });

    // 技能列表
    const skillsContainer = document.getElementById('skills-list');
    skillsContainer.innerHTML = '';
    Object.keys(skillAttributeMap).forEach(skill => {
        const attr = skillAttributeMap[skill];
        const row = document.createElement('div');
        row.className = 'skill-row';
        row.innerHTML = `
                <input type="checkbox" class="char-checkbox skill-checkbox" data-skill="${skill}" disabled onchange="onSkillChange('${skill}', this.checked, this)">
                <span class="skill-value" id="skill-val-${skill}">0</span>
                <span class="skill-name">${skillNames[skill]}</span>
                <span class="skill-attr">(${attrNames[attr]})</span>
            `;
        skillsContainer.appendChild(row);
    });
}

// 获取当前属性值
function getAttributeValue(attr) {
    const input = document.getElementById(attrInputIds[attr]);
    return parseInt(input.value) || 0;
}

// 获取熟练加值
function getProficiencyBonus() {
    return parseInt(document.getElementById('proficiency-bonus').value) || 2;
}

// 更新豁免检定显示
function updateSavingThrowsDisplay() {
    if (!currentCharacter) return;
    const bonus = getProficiencyBonus();
    ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma'].forEach(attr => {
        const baseValue = getAttributeValue(attr);
        const isProficient = currentCharacter.savingThrows.includes(attr);
        const value = isProficient ? baseValue + bonus : baseValue;
        document.getElementById(`save-val-${attr}`).textContent = value;
        document.querySelector(`.save-checkbox[data-attr="${attr}"]`).checked = isProficient;
    });
}

// 更新技能显示
function updateSkillsDisplay() {
    if (!currentCharacter) return;
    const bonus = getProficiencyBonus();
    Object.keys(skillAttributeMap).forEach(skill => {
        const attr = skillAttributeMap[skill];
        const baseValue = getAttributeValue(attr);
        const isProficient = currentCharacter.skills.includes(skill);
        const value = isProficient ? baseValue + bonus : baseValue;
        document.getElementById(`skill-val-${skill}`).textContent = value;
        document.querySelector(`.skill-checkbox[data-skill="${skill}"]`).checked = isProficient;
    });
}

// 豁免检定勾选变化
function onSavingThrowChange(attr, checked, checkbox) {
    if (!currentCharacter || !isCharEditMode) {
        checkbox.checked = !checked;
        return;
    }
    if (checked && currentCharacter.savingThrows.length >= 2) {
        checkbox.checked = false;
        showCharToast('豁免检定最多选择2个', true);
        return;
    }
    if (checked) {
        currentCharacter.savingThrows.push(attr);
    } else {
        currentCharacter.savingThrows = currentCharacter.savingThrows.filter(a => a !== attr);
    }
    updateSavingThrowsDisplay();
}

// 技能勾选变化
function onSkillChange(skill, checked, checkbox) {
    if (!currentCharacter || !isCharEditMode) {
        checkbox.checked = !checked;
        return;
    }
    if (checked && currentCharacter.skills.length >= 4) {
        checkbox.checked = false;
        showCharToast('技能最多选择4个', true);
        return;
    }
    if (checked) {
        currentCharacter.skills.push(skill);
    } else {
        currentCharacter.skills = currentCharacter.skills.filter(s => s !== skill);
    }
    updateSkillsDisplay();
}

// ========== 专长系统 ==========

// 更新专长显示
function updateFeatsDisplay() {
    const container = document.getElementById('feats-list');
    container.innerHTML = '';
    const feats = currentCharacter?.feats || [];
    feats.forEach((feat, index) => {
        const item = createFeatElement(feat, index);
        container.appendChild(item);
    });
    // 更新输入框和按钮的禁用状态
    const disabled = !isCharEditMode;
    container.querySelectorAll('.feat-name-input, .feat-desc-input').forEach(input => {
        input.disabled = disabled;
    });
    container.querySelectorAll('.remove-feat-btn').forEach(btn => {
        btn.style.display = isCharEditMode ? 'block' : 'none';
    });
}

// 创建专长元素
function createFeatElement(feat, index) {
    const item = document.createElement('div');
    item.className = 'feat-item';
    item.dataset.index = index;
    item.innerHTML = `
            <input type="text" class="feat-name-input" placeholder="专长名称" value="${escapeHtml(feat.name || '')}" disabled>
            <textarea class="feat-desc-input" placeholder="专长描述" disabled>${escapeHtml(feat.description || '')}</textarea>
            <button class="remove-feat-btn" onclick="removeFeat(${index})" style="display: none;">×</button>
        `;
    return item;
}

// 同步UI中的专长内容到currentCharacter
function syncFeatsFromUI() {
    if (!currentCharacter) return;
    currentCharacter.feats = getFeatsFromUI();
}

// 添加专长
function addFeat() {
    if (!currentCharacter || !isCharEditMode) return;
    // 先保存当前UI中已填写的内容
    syncFeatsFromUI();
    currentCharacter.feats.push({ name: '', description: '' });
    updateFeatsDisplay();
}

// 删除专长
function removeFeat(index) {
    if (!currentCharacter || !isCharEditMode) return;
    // 先保存当前UI中已填写的内容
    syncFeatsFromUI();
    currentCharacter.feats.splice(index, 1);
    updateFeatsDisplay();
}

// 从 UI 获取专长数据
function getFeatsFromUI() {
    const feats = [];
    document.querySelectorAll('.feat-item').forEach(item => {
        const name = item.querySelector('.feat-name-input').value.trim();
        const description = item.querySelector('.feat-desc-input').value.trim();
        // 只保存非空的专长
        if (name || description) {
            feats.push({ name, description });
        }
    });
    return feats;
}

// 属性输入变化时更新派生值
function onAttributeChange() {
    if (!currentCharacter) return;
    // 更新 currentCharacter 中的属性值
    currentCharacter.attributes = {
        strength: parseInt(document.getElementById('attr-str').value) || 0,
        dexterity: parseInt(document.getElementById('attr-dex').value) || 0,
        constitution: parseInt(document.getElementById('attr-con').value) || 0,
        intelligence: parseInt(document.getElementById('attr-int').value) || 0,
        wisdom: parseInt(document.getElementById('attr-wis').value) || 0,
        charisma: parseInt(document.getElementById('attr-cha').value) || 0
    };
    updateSavingThrowsDisplay();
    updateSkillsDisplay();
}

const DEFAULT_AC = 12;   // 护甲默认值：老卡没有这个字段时也按它显示

// 新建角色卡
function newCharacter() {
    currentCharacter = {
        name: '',
        hp: { cur: 10, max: 10 },
        ac: DEFAULT_AC,
        proficiencyBonus: 2,
        attributes: {
            strength: 0,
            dexterity: 0,
            constitution: 0,
            intelligence: 0,
            wisdom: 0,
            charisma: 0
        },
        savingThrows: [],
        skills: [],
        feats: []
    };
    loadCharacterToUI();
    document.getElementById('char-sheet').classList.add('visible');
    isCharEditMode = true;
    updateCharEditUI();
}

// 加载角色卡数据到 UI
function loadCharacterToUI() {
    if (!currentCharacter) return;
    document.getElementById('char-name').value = currentCharacter.name;
    document.getElementById('char-hp-cur').value = currentCharacter.hp.cur;
    document.getElementById('char-hp-max').value = currentCharacter.hp.max;
    // 这个字段是后加的，老卡里没有，一律按默认值显示（保存时补上）
    document.getElementById('char-ac').value = Number.isFinite(currentCharacter.ac) ? currentCharacter.ac : DEFAULT_AC;
    document.getElementById('proficiency-bonus').value = currentCharacter.proficiencyBonus || 2;
    document.getElementById('attr-str').value = currentCharacter.attributes.strength;
    document.getElementById('attr-dex').value = currentCharacter.attributes.dexterity;
    document.getElementById('attr-con').value = currentCharacter.attributes.constitution;
    document.getElementById('attr-int').value = currentCharacter.attributes.intelligence;
    document.getElementById('attr-wis').value = currentCharacter.attributes.wisdom;
    document.getElementById('attr-cha').value = currentCharacter.attributes.charisma;
    updateSavingThrowsDisplay();
    updateSkillsDisplay();
    updateFeatsDisplay();
}

// 从 UI 获取角色卡数据
function getCharacterFromUI() {
    // AC 用 parseInt 单独判一次：`|| DEFAULT_AC` 会把填 0 的卡悄悄改回 12
    const ac = parseInt(document.getElementById('char-ac').value, 10);
    return {
        name: document.getElementById('char-name').value.trim(),
        hp: {
            cur: parseInt(document.getElementById('char-hp-cur').value) || 0,
            max: parseInt(document.getElementById('char-hp-max').value) || 0
        },
        ac: Number.isFinite(ac) ? ac : DEFAULT_AC,
        proficiencyBonus: parseInt(document.getElementById('proficiency-bonus').value) || 2,
        attributes: {
            strength: parseInt(document.getElementById('attr-str').value) || 0,
            dexterity: parseInt(document.getElementById('attr-dex').value) || 0,
            constitution: parseInt(document.getElementById('attr-con').value) || 0,
            intelligence: parseInt(document.getElementById('attr-int').value) || 0,
            wisdom: parseInt(document.getElementById('attr-wis').value) || 0,
            charisma: parseInt(document.getElementById('attr-cha').value) || 0
        },
        savingThrows: currentCharacter ? [...currentCharacter.savingThrows] : [],
        skills: currentCharacter ? [...currentCharacter.skills] : [],
        feats: getFeatsFromUI()
    };
}

// 切换编辑模式
function toggleCharEditMode() {
    isCharEditMode = !isCharEditMode;
    updateCharEditUI();
}

// 更新编辑模式 UI
function updateCharEditUI() {
    const disabled = !isCharEditMode;
    document.querySelectorAll('.char-input').forEach(input => {
        input.disabled = disabled;
    });
    document.querySelectorAll('.char-checkbox').forEach(cb => {
        cb.disabled = disabled;
    });
    // 专长相关的输入框和按钮
    document.querySelectorAll('.feat-name-input, .feat-desc-input').forEach(input => {
        input.disabled = disabled;
    });
    document.querySelectorAll('.remove-feat-btn').forEach(btn => {
        btn.style.display = isCharEditMode ? 'block' : 'none';
    });
    const addFeatBtn = document.getElementById('add-feat-btn');
    if (addFeatBtn) addFeatBtn.disabled = disabled;
    document.getElementById('char-edit-btn').textContent = isCharEditMode ? '取消' : '编辑';
}

// 保存角色卡
function saveCharacterData() {
    const data = getCharacterFromUI();
    if (!data.name) {
        showCharToast('请输入角色名', true);
        return;
    }
    currentCharacter = data;
    socket.emit('character:save', data);
}

// 从下拉框加载角色卡
function loadSelectedCharacter() {
    const select = document.getElementById('char-select');
    const name = select.value;
    if (name) {
        socket.emit('character:load', { name });
    }
    select.value = '';  // 重置选择
}

// 更新角色卡下拉列表
function updateCharacterSelect(names) {
    const select = document.getElementById('char-select');
    select.innerHTML = '<option value="">-- 读取角色卡 --</option>';
    names.forEach(name => {
        const option = document.createElement('option');
        option.value = name;
        option.textContent = name;
        select.appendChild(option);
    });
}

// 更新 DM 角色列表
function updateCharacterList(names) {
    const container = document.getElementById('char-list-items');
    container.innerHTML = '';
    if (names.length === 0) {
        container.innerHTML = '<p style="color: #888; text-align: center;">暂无角色卡</p>';
        return;
    }
    names.forEach(name => {
        const item = document.createElement('div');
        item.className = 'char-list-item';

        // 用 DOM 而不是内联 onclick：名字里带引号也不会把 HTML 拼坏
        const open = document.createElement('div');
        open.className = 'char-open';
        open.innerHTML = `<span class="name">📋 ${escapeHtml(name)}</span>`;
        open.addEventListener('click', () => loadCharacterByName(name));

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'char-del';
        if (protectedCharacters.includes(name)) {
            // 主要角色：换成锁，点不动。服务端也会再拦一道
            del.classList.add('locked');
            del.textContent = '🔒';
            del.title = '主要角色，不可删除';
            del.disabled = true;
        } else {
            del.textContent = '✕';
            del.title = '删除这张角色卡（需要再点一次确认）';
            del.addEventListener('click', (e) => {
                e.stopPropagation();   // 别顺手把卡打开了
                onDeleteCharacterClick(del, name);
            });
        }

        item.appendChild(open);
        item.appendChild(del);
        container.appendChild(item);
    });
}

// 「删除」点第一下后，等第二下确认的时间
const CHAR_DEL_ARM_MS = 3000;
let charDelArm = null;   // { btn, name, timer }

/**
 * 删除角色卡要点两下：第一下变成红底的「确认删除？」，3 秒内再点才真的删。
 * 删掉的是服务端文件里的整张卡，收不回来，所以不做「点一下就删」。
 */
function onDeleteCharacterClick(btn, name) {
    if (charDelArm && charDelArm.btn === btn) {
        disarmCharDelete();
        socket.emit('character:delete', { name });
        return;
    }
    disarmCharDelete();          // 之前别的行还举着手，先放下
    btn.textContent = '确认删除？';
    btn.classList.add('armed');
    charDelArm = { btn, name, timer: setTimeout(disarmCharDelete, CHAR_DEL_ARM_MS) };
}

function disarmCharDelete() {
    if (!charDelArm) return;
    clearTimeout(charDelArm.timer);
    // 列表可能已经重新渲染过，按钮不在文档里了就不用还原
    if (charDelArm.btn.isConnected) {
        charDelArm.btn.textContent = '✕';
        charDelArm.btn.classList.remove('armed');
    }
    charDelArm = null;
}

// DM 点击查看角色
function loadCharacterByName(name) {
    socket.emit('character:load', { name });
}

// 角色卡 Socket 事件
socket.on('character:listResult', (data) => {
    updateCharacterSelect(data.names);
    if (isDM) {
        updateCharacterList(data.names);
    }
});

socket.on('character:loaded', (data) => {
    silentCharLoad = false;
    currentCharacter = data;
    // 只有载入的确实是自己那张卡，才更新左上角血条
    if (data.name === userName) {
        myCharacter = data;
        syncHpHudFromCharacter();
        // 有没有同名角色卡决定麦克风按钮能不能用
        if (window.VoiceRoll) VoiceRoll.refreshAvailability();
    }
    loadCharacterToUI();
    requestCharacterSummary(false);
    document.getElementById('char-sheet').classList.add('visible');
    isCharEditMode = false;
    updateCharEditUI();
});

socket.on('character:saved', (data) => {
    // 数值改了，重新算一句总结（指纹没变则仍走缓存）
    setTimeout(() => requestCharacterSummary(false), 100);
    showCharToast(data.isNew ? '✓ 角色卡已保存' : '✓ 角色卡已更新');
    isCharEditMode = false;
    updateCharEditUI();
    // 刷新列表
    socket.emit('character:list');
});

socket.on('character:error', (data) => {
    showCharToast('✗ ' + data.message, true);
});

// Player 自动加载时，未找到同名角色卡
socket.on('character:summaryPending', () => setAiSummary('正在分析这个角色…', 'loading'));

socket.on('character:summary', (data) => {
    // 可能在等待期间切换了角色卡，只认当前这张
    if (!currentCharacter || data.name !== currentCharacter.name) return;
    if (data.error) setAiSummary(data.error, 'error');
    else setAiSummary(data.summary, 'ok');
});

// 角色卡被 DM 删掉了：名单要刷新，卡主自己的血条、正在查看这张卡的面板也得清掉
socket.on('character:deleted', (data) => {
    const names = data.names || [];
    updateCharacterSelect(names);
    updateCharacterList(names);

    if (currentCharacter && currentCharacter.name === data.name) {
        currentCharacter = null;
        document.getElementById('char-sheet').classList.remove('visible');
    }
    if (data.name === userName) {
        myCharacter = null;
        renderHpHud(null, null);
        // 没有同名角色卡就不能语音/打字掷骰了
        if (window.VoiceRoll) VoiceRoll.refreshAvailability();
    }
    if (isDM) showCharToast(`✓ 已删除角色卡「${data.name}」`);
    else if (data.name === userName) showCharToast('你的角色卡已被 DM 删除', true);
});

socket.on('character:notFound', (data) => {
    if (data && data.name === userName) {
        myCharacter = null;
        renderHpHud(null, null);
        if (window.VoiceRoll) VoiceRoll.refreshAvailability();
    }
    const wasSilent = silentCharLoad;
    silentCharLoad = false;
    // 仅对 Player 显示提示（DM 手动选择、以及进场自动加载时不显示）
    if (!isDM && !wasSilent && data.name === userName) {
        showCharToast('未找到角色数据，请点击新建角色卡', true);
        document.getElementById('char-sheet').classList.remove('visible');
    }
});

// 角色卡 HP 更新（同步侧边栏 HP 显示）
socket.on('character:hpUpdated', (data) => {
    // 血条只跟自己那张卡
    if (myCharacter && myCharacter.name === data.name) {
        myCharacter.hp = data.hp;
        syncHpHudFromCharacter();
    }
    // 角色卡面板显示的是当前查看的卡，按它自己的名字同步
    if (currentCharacter && currentCharacter.name === data.name) {
        currentCharacter.hp = data.hp;
        const curInput = document.getElementById('char-hp-cur');
        const maxInput = document.getElementById('char-hp-max');
        if (curInput) curInput.value = data.hp.cur;
        if (maxInput) maxInput.value = data.hp.max;
    }

    // 遍历所有玩家颜色，找到名字匹配的玩家并更新其 HP 显示
    const colors = ['orange', 'yellow', 'green', 'blue', 'purple', 'black'];
    colors.forEach(color => {
        const nameEl = document.getElementById(`name-${color}`);
        if (nameEl) {
            // 提取玩家名（去掉"（这是我）"后缀）
            const displayName = nameEl.textContent.replace('（这是我）', '').trim();
            if (displayName === data.name) {
                const curEl = document.getElementById(`hp-cur-${color}`);
                const maxEl = document.getElementById(`hp-max-${color}`);
                curEl.textContent = data.hp.cur;
                maxEl.textContent = data.hp.max;
            }
        }
    });
});

// 监听属性输入变化
['attr-str', 'attr-dex', 'attr-con', 'attr-int', 'attr-wis', 'attr-cha'].forEach(id => {
    document.getElementById(id).addEventListener('input', onAttributeChange);
});

// 监听熟练加值变化
document.getElementById('proficiency-bonus').addEventListener('input', () => {
    if (!currentCharacter) return;
    currentCharacter.proficiencyBonus = parseInt(document.getElementById('proficiency-bonus').value) || 2;
    updateSavingThrowsDisplay();
    updateSkillsDisplay();
});

// 初始化角色卡 UI
initCharacterUI();
