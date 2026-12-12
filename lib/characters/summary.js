/**
 * 角色卡的 AI 一句话总结（DeepSeek）。
 *
 * 负责：算缓存指纹、拼 prompt、调 DeepSeek 拿一句话。
 * 不负责：缓存读写和 socket 事件（server.js 的 character:summarize）。
 * 依赖：lib/deepseek.js、shared/dnd-tables.js；system prompt 在同目录的 summary-prompt.txt。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { chat } = require('../deepseek');
const { ATTR_CN, SKILL_CN } = require('../../shared/dnd-tables');

const SYSTEM_PROMPT = fs.readFileSync(path.join(__dirname, 'summary-prompt.txt'), 'utf8');

/**
 * 缓存指纹：只把影响结论的字段纳入，改血量不该触发重新生成。
 * 护甲（ac）也不算——AI 总结讲的是「这个人擅长什么」，护甲不改变那个结论。
 */
function characterFingerprint(c) {
  const src = JSON.stringify({
    name: c.name,
    attributes: c.attributes,
    proficiencyBonus: c.proficiencyBonus,
    savingThrows: [...(c.savingThrows || [])].sort(),
    skills: [...(c.skills || [])].sort(),
    feats: (c.feats || []).map(f => `${f.name}|${f.description}`)
  });
  return crypto.createHash('sha1').update(src).digest('hex').slice(0, 16);
}

function buildSummaryPrompt(c) {
  const bonus = c.proficiencyBonus || 0;
  const attrs = Object.entries(c.attributes || {})
    .map(([k, v]) => `${ATTR_CN[k] || k} ${v >= 0 ? '+' : ''}${v}`).join('，');
  const saves = (c.savingThrows || []).map(a => ATTR_CN[a] || a).join('、') || '无';
  const skills = (c.skills || []).map(k => SKILL_CN[k] || k).join('、') || '无';
  const feats = (c.feats || []).length
    ? (c.feats || []).map(f => `「${f.name}」：${f.description || '（无描述）'}`).join('；')
    : '无';

  return `角色名：${c.name}
六项属性调整值：${attrs}
熟练加值：+${bonus}
擅长的豁免检定：${saves}
熟练的技能：${skills}
专长：${feats}`;
}

/**
 * @param {object} character 角色卡
 * @param {{apiKey: string, model: string}} cfg
 * @returns {Promise<string>} 一句话（换行压成空格）
 * @throws {Error} 见 lib/deepseek.js 的 chat
 */
async function generateCharacterSummary(character, cfg) {
  const text = await chat(cfg, {
    system: SYSTEM_PROMPT,
    user: buildSummaryPrompt(character),
    temperature: 0.7,
    maxTokens: 200,
    timeoutMs: 20000
  });
  return text.replace(/\s*\n\s*/g, ' ');
}

module.exports = { characterFingerprint, generateCharacterSummary };
