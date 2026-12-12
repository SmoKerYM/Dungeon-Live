/*
 * 前端地基：身份（sessionStorage 里的 userData）、socket 连接与重连、HTML 转义。
 * 必须第一个加载——其余每个文件都直接用这里的 socket / userName / isDM / escapeHtml。
 *
 * game.html 的主程序拆成了 public/game/ 下的多个普通 <script>（不是 ES module）：
 * 顶层的变量和函数照旧共享同一个全局作用域，HTML 里的 onclick="..." 不用改。
 * 代价是加载顺序有讲究——加载时就执行的语句只能用到更早加载的文件里的东西，见 game.html 底部的清单。
 */

// --- 用户信息 ---
const userData = JSON.parse(sessionStorage.getItem('userData') || '{}');

if (!userData.name) {
    window.location.href = '/';
}

const userRole = userData.role;
const userName = userData.name;
let userColor = null;
const isDM = userRole === 'DM';

// --- Socket 连接 ---
const socket = io({ transports: ['websocket'] });

let hasJoined = false; // 用于区分首次加入与重连

// 后台标签页被浏览器挂起时，socket.io 自己的退避重连定时器同样被挂起，
// 所以回到前台立刻主动重连一次，不干等下一次退避
document.addEventListener('visibilitychange', () => {
    if (!document.hidden && socket.disconnected) socket.connect();
});
window.addEventListener('focus', () => {
    if (socket.disconnected) socket.connect();
});

// 每次连接（含重连）都发 join，确保服务端重新注册该客户端
socket.on('connect', () => {
    socket.emit('join', {
        name: userName,
        role: userRole,
        password: isDM ? '12138' : ''
    });
});

// HTML转义
function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

// escapeHtml 靠 textContent 实现，不会转义引号——往属性值里塞必须用这个
function escapeAttr(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                       .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
