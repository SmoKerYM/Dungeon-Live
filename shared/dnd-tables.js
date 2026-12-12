/**
 * 属性 / 技能的中文名和对应关系——前后端共用的唯一一份。
 *
 * 谁用：服务端 lib/voice-roll/vocab.js（语音掷骰）、lib/characters/summary.js（角色卡 AI 总结的 prompt）用 require；
 *       前端 public/game/character.js 用 <script src="/shared/dnd-tables.js">，拿全局的 DndTables（角色卡的豁免 / 技能列表）。
 * 写法约束：浏览器和 Node 都要能直接加载，所以只能是纯数据，不 require、不碰 window / DOM。
 */
const DndTables = {
  /** 六项属性 key → 中文名（顺序就是角色卡上的显示顺序） */
  ATTR_CN: {
    strength: '力量',
    dexterity: '敏捷',
    constitution: '体质',
    intelligence: '智力',
    wisdom: '感知',
    charisma: '魅力'
  },

  /** 十八项技能 key → 中文名 */
  SKILL_CN: {
    athletics: '运动', acrobatics: '体操', sleightOfHand: '巧手', stealth: '隐匿',
    arcana: '奥秘', history: '历史', investigation: '调查', nature: '自然',
    religion: '宗教', animalHandling: '驯兽', insight: '洞悉', medicine: '医药',
    perception: '察觉', survival: '求生', deception: '欺瞒', intimidation: '威吓',
    performance: '表演', persuasion: '游说'
  },

  /** 技能 key → 对应属性 key（顺序就是角色卡上技能列表的显示顺序） */
  SKILL_ATTR: {
    athletics: 'strength',
    acrobatics: 'dexterity',
    sleightOfHand: 'dexterity',
    stealth: 'dexterity',
    arcana: 'intelligence',
    history: 'intelligence',
    investigation: 'intelligence',
    nature: 'intelligence',
    religion: 'intelligence',
    animalHandling: 'wisdom',
    insight: 'wisdom',
    medicine: 'wisdom',
    perception: 'wisdom',
    survival: 'wisdom',
    deception: 'charisma',
    intimidation: 'charisma',
    performance: 'charisma',
    persuasion: 'charisma'
  }
};

if (typeof module !== 'undefined') module.exports = DndTables;
