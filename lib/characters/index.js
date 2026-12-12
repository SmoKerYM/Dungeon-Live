/**
 * 角色卡：列表、加载、保存、改血量、删除（仅 DM）、AI 一句话总结。
 *
 * 负责：characters.json（每次现读、立即写，带缩进）与 character:* 的全部 socket 事件。
 *       受保护的卡（protectedNames）谁都删不掉——真正的拦截在这里，前端的锁只是提示。
 * 不负责：AI 总结的 prompt 与调用（./summary.js）。
 *
 * 谁调用：server.js——createCharacters(...) 一次，每个连接 register(socket, { getPlayer })；
 *         语音掷骰按名取卡用 get(name)，加入 / 选色时附带血量用 getHP(name)。
 */
const store = require('../store');
const { characterFingerprint, generateCharacterSummary } = require('./summary');

/**
 * @param {object} opts
 * @param {import('socket.io').Server} opts.io
 * @param {string} opts.file characters.json 路径
 * @param {string[]} opts.protectedNames 不可删除的角色卡名
 * @param {{apiKey: string, model: string}} opts.deepseek
 */
function createCharacters({ io, file, protectedNames, deepseek }) {
  // 读取所有角色卡（每次现读文件，卡不多）
  function loadCharacters() {
    return store.readJson(file, {});
  }

  // 保存角色卡
  function saveCharacter(characterData) {
    const characters = loadCharacters();
    const isNew = !characters[characterData.name];
    characters[characterData.name] = characterData;
    const err = store.writeJson(file, characters, { pretty: true });
    return err ? { success: false, error: err.message } : { success: true, isNew };
  }

  // 删除指定角色卡（仅 DM 会走到这里）。删掉的是文件里的一整条，收不回来
  function deleteCharacter(name) {
    const characters = loadCharacters();
    if (!characters[name]) return { success: false, error: '角色卡不存在' };
    delete characters[name];
    const err = store.writeJson(file, characters, { pretty: true });
    return err ? { success: false, error: err.message } : { success: true };
  }

  // 获取角色卡名称列表
  function getCharacterNames() {
    const characters = loadCharacters();
    return Object.keys(characters);
  }

  // 获取指定角色卡
  function getCharacter(name) {
    const characters = loadCharacters();
    return characters[name] || null;
  }

  // 根据玩家名获取角色卡 HP
  function getCharacterHP(playerName) {
    const character = getCharacter(playerName);
    if (character && character.hp) {
      return { cur: character.hp.cur, max: character.hp.max };
    }
    return null;
  }

  function register(socket, { getPlayer }) {
    // 角色卡列表 (所有人)
    socket.on('character:list', () => {
      const names = getCharacterNames();
      socket.emit('character:listResult', { names });
    });

    // 加载角色卡 (所有人)
    socket.on('character:load', (data) => {
      const player = getPlayer();
      if (!player) return;

      const character = getCharacter(data.name);
      if (character) {
        socket.emit('character:loaded', character);
      } else {
        // 使用 notFound 事件，区分于其他错误
        socket.emit('character:notFound', { name: data.name });
      }
    });

    // 保存角色卡 (所有人)
    // 只改血量，不动角色卡其它字段
    // （血条 UI 在角色卡没载入 DOM 时也能用，走整卡保存会把其它字段冲掉）
    socket.on('character:setHp', ({ name, cur, max }) => {
      const player = getPlayer();
      if (!player || typeof name !== 'string') return;
      // 玩家只能改自己的角色卡，DM 可以改任何人的
      if (player.role !== 'DM' && name !== player.name) return;

      const characters = loadCharacters();
      const character = characters[name];
      if (!character) { socket.emit('character:error', { message: `没有找到角色卡：${name}` }); return; }

      if (!character.hp) character.hp = { cur: 0, max: 0 };
      if (Number.isFinite(max)) character.hp.max = Math.max(0, Math.round(max));
      if (Number.isFinite(cur)) character.hp.cur = Math.round(cur);
      // 当前血量夹在 0 与上限之间
      character.hp.cur = Math.max(0, Math.min(character.hp.cur, character.hp.max));

      const result = saveCharacter(character);
      if (!result.success) {
        socket.emit('character:error', { message: '保存失败: ' + result.error });
        return;
      }
      io.emit('character:hpUpdated', { name, hp: character.hp });
    });

    // 角色卡 AI 总结：命中指纹就直接返回缓存，不调 API
    socket.on('character:summarize', async ({ name, force }) => {
      const player = getPlayer();
      if (!player || typeof name !== 'string') return;

      const characters = loadCharacters();
      const character = characters[name];
      if (!character) {
        socket.emit('character:summary', { name, error: `没有找到角色卡：${name}` });
        return;
      }

      const fingerprint = characterFingerprint(character);
      const cached = character.aiSummary;
      if (!force && cached && cached.fingerprint === fingerprint && cached.text) {
        socket.emit('character:summary', { name, summary: cached.text, cached: true });
        return;
      }

      socket.emit('character:summaryPending', { name });
      try {
        const text = await generateCharacterSummary(character, deepseek);
        character.aiSummary = { text, fingerprint, at: Date.now() };
        saveCharacter(character);
        console.log(`为角色卡「${name}」生成了 AI 总结`);
        socket.emit('character:summary', { name, summary: text, cached: false });
      } catch (err) {
        console.error('生成角色卡总结失败:', err.message);
        socket.emit('character:summary', {
          name,
          error: err.code === 'NO_KEY' ? '服务端未配置 DEEPSEEK_API_KEY' : 'AI 总结生成失败，请稍后重试'
        });
      }
    });

    socket.on('character:save', (data) => {
      const player = getPlayer();
      if (!player) return;

      if (!data.name || !data.name.trim()) {
        socket.emit('character:error', { message: '角色名不能为空' });
        return;
      }

      const result = saveCharacter(data);
      if (result.success) {
        socket.emit('character:saved', { name: data.name, isNew: result.isNew });
        console.log(`${player.name} 保存了角色卡: ${data.name}`);
        // 广播 HP 更新给所有客户端（用于更新侧边栏 HP 显示）
        io.emit('character:hpUpdated', { name: data.name, hp: data.hp });
      } else {
        socket.emit('character:error', { message: '保存失败: ' + result.error });
      }
    });

    // 删除角色卡（仅 DM）。二次确认在前端，这里只认 DM 身份
    socket.on('character:delete', ({ name }) => {
      const player = getPlayer();
      if (player?.role !== 'DM') return;
      if (typeof name !== 'string' || !name.trim()) return;

      // 规则保护：主要角色的卡谁都删不掉。前端也会把这几张的 ✕ 换成锁，
      // 但真正说了算的是这里——客户端是可以被绕过的
      if (protectedNames.includes(name)) {
        socket.emit('character:error', { message: `「${name}」是主要角色，已设为不可删除` });
        return;
      }

      const result = deleteCharacter(name);
      if (!result.success) {
        socket.emit('character:error', { message: '删除失败: ' + result.error });
        return;
      }
      console.log(`DM "${player.name}" 删除了角色卡: ${name}`);

      // 广播给所有人：名单要刷新；卡主自己的血条、正在查看这张卡的面板也得跟着清掉
      io.emit('character:deleted', { name, names: getCharacterNames() });
    });
  }

  return { register, get: getCharacter, getHP: getCharacterHP };
}

module.exports = { createCharacters };
