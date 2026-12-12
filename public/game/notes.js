/*
 * 共享笔记（左栏）与登场人物表（右栏）。
 * ⚠️ notes:update / notes:sync 这对接线是承重墙，曾在一次重构里被删掉、丢了一整天的笔记（见 CLAUDE.md）。
 *    改这里之后跑 npm test：冒烟测试会走一遍「写 → 落盘 → 对方收到 → 刷新还在」。
 */

// --- 共享笔记同步 ---
// 这套接线在「全屏地图 + 液态悬浮界面」重构（93db83e）里被整段删掉了，
// 于是笔记框变成了只读一次的本地草稿纸：进游戏时从服务端灌一次，之后
// 写的东西既不落盘也不同步给别人，一刷新就没。别再把它删了
const notesTextarea = document.getElementById('notes-textarea');
let notesTimeout = null;
let pendingRemoteNotes = null;   // 自己正在打字时收到的别人那份，等失焦再补上

function flushNotes() {
    if (notesTimeout === null) return;
    clearTimeout(notesTimeout);
    notesTimeout = null;
    socket.emit('notes:update', notesTextarea.value);
}

notesTextarea.oninput = () => {
    pendingRemoteNotes = null;   // 自己改了，远端那份作废：本地这份马上就发出去
    clearTimeout(notesTimeout);
    notesTimeout = setTimeout(() => {
        notesTimeout = null;
        socket.emit('notes:update', notesTextarea.value);
    }, 500);   // 500ms 防抖
};

// 关页面/切后台时把还没发出去的那 500ms 补发掉，别让最后一句话丢在防抖里
window.addEventListener('pagehide', flushNotes);
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushNotes();
});

socket.on('notes:sync', (content) => {
    // 正在打字时不覆盖，否则会把光标和刚写的半句一起冲掉
    if (document.activeElement === notesTextarea) { pendingRemoteNotes = content; return; }
    notesTextarea.value = content;
});

notesTextarea.addEventListener('blur', () => {
    // 自己还有没发出去的改动就以自己为准，否则补上刚才压着的那份别人的。
    // 两条路都得让「框里显示的」和「服务端存的」是同一份，不能各留一半
    if (notesTimeout !== null) { flushNotes(); pendingRemoteNotes = null; return; }
    if (pendingRemoteNotes !== null) {
        notesTextarea.value = pendingRemoteNotes;
        pendingRemoteNotes = null;
    }
});

// --- 登场人物表 ---
// 这两行声明也是在 93db83e 里一起被删的：没有 charNotesTimeout，onCharacterNoteChange 第一句
// clearTimeout(charNotesTimeout) 就抛 ReferenceError，改名字 / 信息从此既不同步也不落盘
// （只有「+ 添加人物」和 ✕ 直接发事件，还能用）。冒烟测试「登场人物表」那步会抓到
let localCharacterNotes = [];   // 由 joinSuccess / characterNotes:sync 灌入
let charNotesTimeout = null;

function renderCharacterNotes() {
    const tbody = document.getElementById('char-notes-body');
    tbody.innerHTML = '';
    localCharacterNotes.forEach((item, index) => {
        const tr = document.createElement('tr');
        const escapedInfo = (item.info || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        tr.innerHTML = `
                <td><input type="text" value="${(item.name || '').replace(/"/g, '&quot;')}" placeholder="名字" oninput="onCharacterNoteChange()"></td>
                <td><textarea placeholder="信息" oninput="onCharacterNoteChange(); autoResizeTextarea(this)" rows="1">${escapedInfo}</textarea></td>
                <td><button class="char-notes-remove-btn" onclick="removeCharacterNote(${index})">✕</button></td>
            `;
        tbody.appendChild(tr);
        // 初始自适应高度
        const ta = tr.querySelector('textarea');
        if (ta) autoResizeTextarea(ta);
    });
}

function autoResizeTextarea(el) {
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
}

function addCharacterNote() {
    localCharacterNotes.push({ name: '', info: '' });
    renderCharacterNotes();
    emitCharacterNotes();
}

function removeCharacterNote(index) {
    localCharacterNotes.splice(index, 1);
    renderCharacterNotes();
    emitCharacterNotes();
}

function onCharacterNoteChange() {
    clearTimeout(charNotesTimeout);
    charNotesTimeout = setTimeout(() => {
        // 从 DOM 读取所有输入值
        const rows = document.querySelectorAll('#char-notes-body tr');
        localCharacterNotes = Array.from(rows).map(row => {
            const nameInput = row.querySelector('input');
            const infoTextarea = row.querySelector('textarea');
            return { name: nameInput.value, info: infoTextarea.value };
        });
        emitCharacterNotes();
    }, 500);
}

function emitCharacterNotes() {
    socket.emit('characterNotes:update', localCharacterNotes);
}

socket.on('characterNotes:sync', (data) => {
    localCharacterNotes = data;
    renderCharacterNotes();
});
