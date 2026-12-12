/*
 * 进房间之后的一切「人」相关：权限分区、玩家卡片与在线状态、选色、身份标识、退出，
 * 以及 joinSuccess 等会话类 socket 事件（joinSuccess 负责把服务端给的整份状态灌进各个模块）。
 */

// --- 权限控制 ---
function applyPermissions() {
    if (!isDM) {
        // 隐藏 DM 专用区域
        document.querySelectorAll('.dm-only').forEach(el => {
            el.style.display = 'none';
        });

        // 显示玩家专用区域
        document.querySelectorAll('.player-only').forEach(el => {
            el.style.display = 'block';
        });

        // 保留缩放滑块（玩家可自行缩放）
        // document.getElementById('top-controls').style.display = 'none';

        // 禁用角色按钮的生成棋子功能（点击不生成棋子）
        document.querySelectorAll('.player-btn').forEach(btn => {
            btn.classList.add('disabled');
            btn.onclick = null;
        });
    }
}

// 显示玩家卡片
function showPlayerCard(color, playerName, isMe = false, characterHP = null) {
    const row = document.getElementById(`row-${color}`);
    if (row) {
        row.style.display = 'flex';
        const nameEl = document.getElementById(`name-${color}`);
        nameEl.textContent = isMe ? `${playerName}（这是我）` : playerName;

        // 更新 HP 显示（从角色卡读取）
        const curEl = document.getElementById(`hp-cur-${color}`);
        const maxEl = document.getElementById(`hp-max-${color}`);
        if (characterHP) {
            curEl.textContent = characterHP.cur;
            maxEl.textContent = characterHP.max;
        } else {
            curEl.textContent = '_';
            maxEl.textContent = '_';
        }

        // 如果是自己的卡片，启用点击生成棋子功能
        if (isMe) {
            const btn = row.querySelector('.player-btn');
            btn.classList.remove('disabled');
            btn.onclick = () => spawnToken(color);
        }

        // 隐藏"暂无玩家"提示
        document.getElementById('no-players-hint').style.display = 'none';
    }
}

// 按名单把掉线（宽限期内）的玩家行标灰
function applyRosterPresence() {
    const offlineColors = new Set(
        rosterData.filter(r => r.online === false && r.color).map(r => r.color)
    );
    document.querySelectorAll('.player-row').forEach(row => {
        const btn = row.querySelector('.player-btn');
        if (!btn) return;
        row.classList.toggle('offline', offlineColors.has(btn.dataset.color));
    });
}

// 隐藏玩家卡片
function hidePlayerCard(color) {
    const row = document.getElementById(`row-${color}`);
    if (row) {
        row.style.display = 'none';
        // 检查是否还有可见的玩家行
        let hasVisiblePlayers = false;
        document.querySelectorAll('.player-row').forEach(r => {
            if (r.style.display !== 'none') hasVisiblePlayers = true;
        });
        if (!hasVisiblePlayers) {
            document.getElementById('no-players-hint').style.display = 'block';
        }
    }
}

// 更新颜色选择器中的可用状态
function updateColorOptions(takenColors) {
    document.querySelectorAll('.color-option').forEach(option => {
        const color = option.getAttribute('onclick').match(/'(\w+)'/)[1];
        if (takenColors.includes(color)) {
            option.classList.add('taken');
        } else {
            option.classList.remove('taken');
        }
    });
}

// --- 颜色选择 ---
function chooseColor(color) {
    // 检查颜色是否已被占用（由CSS类控制，但也做个检查）
    const option = document.querySelector(`.color-option[onclick*="'${color}'"]`);
    if (option && option.classList.contains('taken')) {
        alert('该颜色已被其他玩家选择');
        return;
    }

    userColor = color;
    updateIdentityBadge();
    socket.emit('selectColor', color);
    document.getElementById('color-modal').style.display = 'none';
    addSystemMessage(`你选择了 ${color} 颜色`);
}

// 左上角身份标识：DM/玩家 + 自己的颜色 + 名字
function updateIdentityBadge() {
    const badge = document.getElementById('identity-badge');
    badge.classList.toggle('is-dm', isDM);
    document.getElementById('identity-role').textContent = isDM ? 'DM' : '玩家';
    document.getElementById('identity-name').textContent = userName;
    document.getElementById('identity-dot').style.background =
        isDM ? DM_AVATAR_HEX : (PLAYER_COLOR_HEX[userColor] || NO_COLOR_HEX);
}

// --- 退出游戏 ---
// 主动退出不走宽限期：立刻释放颜色、移除棋子，别人会看到「xxx 离开了游戏」
function exitGame() {
    if (!confirm('确定要退出游戏吗？退出后需要重新输入名字登录。')) return;
    socket.emit('player:leave');
    sessionStorage.removeItem('userData');
    // 给退出事件留一点发送时间，再回登录页
    setTimeout(() => { window.location.href = '/'; }, 150);
}

// --- Socket 事件监听 ---
socket.on('joinSuccess', (data) => {
    console.log('加入成功，同步游戏数据...', data);

    voiceRollEnabled = !!data.voiceRollEnabled;
    protectedCharacters = Array.isArray(data.protectedCharacters) ? data.protectedCharacters : [];
    if (window.VoiceRoll) VoiceRoll.refreshAvailability();
    if (window.Combat) Combat.sync(data.combat);

    // 重连时清理旧状态，防止 Konva 节点堆叠和数据重复
    if (hasJoined) {
        ['orange', 'yellow', 'green', 'blue', 'purple'].forEach(c => hidePlayerCard(c));
        if (konvaStage) {
            placedMapNodes.forEach(node => node.destroy());
            placedMapNodes.clear();
            placedMapOverlays.forEach(ov => ov.wrap.remove());
            placedMapOverlays.clear();
            selectedPlacedMapId = null;
            worldTokenNodes.forEach(node => node.destroy());
            worldTokenNodes.clear();
            worldNpcNodes.forEach(node => node.destroy());
            worldNpcNodes.clear();
            worldDrawingNodes.forEach(node => node.destroy());
            worldDrawingNodes.clear();
            worldRectNodes.forEach(node => node.destroy());
            worldRectNodes.clear();
            liveStrokeNodes.forEach(node => node.destroy());
            liveStrokeNodes.clear();
            worldFogNodes.forEach(node => node.destroy());
            worldFogNodes.clear();
        }
    }
    hasJoined = true;

    // 恢复 DM 画笔/矩形颜色偏好
    if (isDM && data.uiPrefs) {
        penColor = data.uiPrefs.penColor || '#cc0000';
        rectColor = data.uiPrefs.rectColor || '#cc0000';
        penCustomColor = penColor;
        rectCustomColor = rectColor;
    }

    if (data.dmName) {
        document.getElementById('dm-name').textContent = data.dmName;
    }

    // 套用该用户上次的浮动窗口布局（按名字存在服务端）
    applySavedLayout(data.layout);

    // 更新颜色选择弹窗
    if (data.takenColors) {
        updateColorOptions(data.takenColors);
    }

    const gs = data.gameState;
    if (!gs) return;

    // 恢复笔记（服务端那份才是准的，空也要盖掉本地残留）
    notesTextarea.value = gs.notes || '';
    pendingRemoteNotes = null;

    // 回放聊天历史
    if (Array.isArray(gs.chatHistory) && gs.chatHistory.length > 0) {
        clearChatLog();
        gs.chatHistory.forEach(entry => {
            if (entry.type === 'chat') {
                addChatMessage(entry);
            } else if (entry.type === 'dice') {
                addDiceMessage(entry);
            }
        });
    }

    // 恢复人物记录
    localCharacterNotes = gs.characterNotes || [];
    renderCharacterNotes();

    // 恢复所有已加入玩家的侧边栏卡片
    if (gs.players) {
        gs.players.forEach(p => {
            if (p.color) {
                const isMe = (p.name === userName && p.role === userRole);
                if (isMe) userColor = p.color;
                showPlayerCard(p.color, p.name, isMe, p.characterHP);
            }
        });
    }

    // 玩家进场就拉一次自己的角色卡，让右上角血条立刻有数据
    // （DM 没有同名角色卡，血条跟着他在角色卡面板里打开的那张走）
    if (!isDM) {
        silentCharLoad = true;
        socket.emit('character:load', { name: userName });
    }

    // 重连时颜色已由服务端保留，不该再弹选色框
    // （startApp 在 joinSuccess 到达前就同步跑完了，那时 userColor 还是 null）
    if (userColor) document.getElementById('color-modal').style.display = 'none';
    updateIdentityBadge();

    // 恢复 Konva 世界状态（先清空防止重连时重复 push）
    if (gs.world) {
        placedMapsData.length = 0;
        worldTokensData.length = 0;
        worldNpcsData.length = 0;
        worldDrawingsData.length = 0;
        worldRectsData.length = 0;
        worldFogData.length = 0;

        if (Array.isArray(gs.world.placedMaps) && gs.world.placedMaps.length > 0) {
            gs.world.placedMaps.forEach(pm => placedMapsData.push(pm));
            const assetIds = [...new Set(gs.world.placedMaps.map(pm => pm.assetId))];
            assetIds.forEach(assetId => socket.emit('mapAsset:fetch', assetId));
        }
        if (Array.isArray(gs.world.tokens)) {
            gs.world.tokens.forEach(t => worldTokensData.push(t));
        }
        if (Array.isArray(gs.world.npcs)) {
            gs.world.npcs.forEach(n => worldNpcsData.push(n));
        }
        if (Array.isArray(gs.world.freeDrawings)) {
            gs.world.freeDrawings.forEach(d => worldDrawingsData.push(d));
        }
        if (Array.isArray(gs.world.rects)) {
            gs.world.rects.forEach(r => worldRectsData.push(r));
        }
        if (Array.isArray(gs.world.fogRects)) {
            gs.world.fogRects.forEach(f => worldFogData.push(f));
        }
    }

    // stage 已初始化（startApp 中调用），此处直接渲染待渲染对象
    if (konvaStage) renderPendingWorldObjects();

    // 重连时自动重选颜色，恢复玩家侧边栏卡片和服务端颜色注册
    if (userColor) {
        socket.emit('selectColor', userColor);
    }
});

// 加入被拒（DM 席位已被占等）——否则会停在一个空白的死页面上
socket.on('joinError', (message) => {
    sessionStorage.removeItem('userData');
    alert(message);
    window.location.href = '/';
});

socket.on('playerJoined', (data) => {
    addSystemMessage(`${data.name} (${data.role}) 加入了游戏`);
    if (data.dmName) {
        document.getElementById('dm-name').textContent = data.dmName;
    }
});

socket.on('playerLeft', (data) => {
    addSystemMessage(`${data.name} 离开了游戏`);
    // 隐藏该玩家的角色卡
    if (data.color) {
        hidePlayerCard(data.color);
    }
});

socket.on('dmLeft', () => {
    document.getElementById('dm-name').textContent = '已离开';
    addSystemMessage('DM 已离开游戏');
});

socket.on('colorSelected', (data) => {
    // 判断是否是自己
    const isMe = (data.color === userColor);
    showPlayerCard(data.color, data.name, isMe, data.characterHP);
});

socket.on('takenColors', (colors) => {
    updateColorOptions(colors);
});

socket.on('colorError', (message) => {
    alert(message);
});
