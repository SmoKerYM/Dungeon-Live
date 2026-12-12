/**
 * 骰子卡片上前后端都要用的东西——唯一的一份。
 *
 * 谁用：服务端 lib/voice-roll/dice.js（formatModifierBreakdown）、server.js（校验 dice:react 的表情）用 require；
 *       前端 game.html 的 buildDiceCard / reaction、public/voice-roll/damage-card.js 用
 *       <script src="/shared/dice-card.js">，拿全局的 DiceCardShared。
 * 写法约束：浏览器和 Node 都要能直接加载，所以不 require、不碰 window / DOM。
 */
const DiceCardShared = {
  /** 骰子卡片能用的 reaction；服务端只认这里面的 emoji */
  DICE_REACTIONS: [
    { emoji: '❓', title: '？？？' },
    { emoji: '❗', title: '！！！' },
    { emoji: '😂', title: '笑死' },
    { emoji: '🫳', title: '摸摸头' },
    { emoji: '😡', title: '愤怒' },
    { emoji: '💀', title: '寄了' },
    { emoji: '🍀', title: '欧皇附体' },
    { emoji: '🤡', title: '小丑竟是我自己' },
    { emoji: '🙏', title: '骰神保佑' }
  ],

  /**
   * 把明细项排成卡片上那一行，例如
   * 「15 + 3 敏捷（未提武器·力敏取高）+ 2 熟练（明说加熟练）= 20」。
   * 命中投那一行和伤害那一行都用它。
   *
   * 排版规则：各段之间留一个空格，但中文右括号「）」后面不再留——全角括号自带视觉间距。
   * 熟练值为 0 的那一项写成「+ 未加熟练（理由）」：「没加熟练」本身也是要被看见的信息。
   *
   * @param {string} head 骰子那一段，原样拼进去（前端传的是已经转义好的 HTML，例如 max(<span>17</span>, 4)）
   * @param {Array<{name: string, value: number, note?: string}>} parts
   * @param {number|string} total 最终结果
   * @param {(s: string) => string} [esc] 转义函数；前端传 escapeHtml，服务端不传（纯文本）
   * @returns {string}
   */
  formatBreakdown(head, parts, total, esc = String) {
    const tokens = [head];
    for (const p of parts) {
      const note = p.note ? `（${esc(p.note)}）` : '';
      if (p.value === 0 && p.name === '熟练') tokens.push(`+ 未加熟练${note}`);
      else tokens.push(`${p.value < 0 ? '−' : '+'} ${Math.abs(p.value)} ${esc(p.name)}${note}`);
    }
    tokens.push(`= ${esc(String(total))}`);
    return tokens.join(' ').replace(/）\s+/g, '）');
  }
};

if (typeof module !== 'undefined') module.exports = DiceCardShared;
