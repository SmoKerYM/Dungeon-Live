/**
 * DeepSeek chat completions 的唯一调用点（角色卡总结、语音掷骰兜底、前情提要共用）。
 *
 * 只管「发请求 → 拿回模型输出的文本」：prompt 怎么写、输出怎么解析和校验，都是调用方的事。
 * 三个任务都用不上推理，一律关掉 thinking——推理版输入贵约 4 倍、输出贵约 3 倍。
 */
const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';

/**
 * @param {{apiKey: string, model: string}} cfg 来自 lib/config.js 的 DEEPSEEK
 * @param {object} req
 * @param {string} req.system system prompt（固定不变的放这里，DeepSeek 前缀缓存能命中省钱）
 * @param {string} req.user
 * @param {number} req.temperature
 * @param {number} req.maxTokens
 * @param {number} req.timeoutMs
 * @param {boolean} [req.json] 要求输出 JSON 对象（response_format: json_object）
 * @returns {Promise<string>} 模型输出，已 trim、非空
 * @throws {Error} 没配 key（err.code = 'NO_KEY'）、超时 / 网络错误、非 2xx、内容为空。
 *                 调用方要把「调不通」和「调通了但结果不能用」分开报给用户
 */
async function chat(cfg, { system, user, temperature, maxTokens, timeoutMs, json = false }) {
  if (!cfg || !cfg.apiKey) {
    const err = new Error('服务端未配置 DEEPSEEK_API_KEY');
    err.code = 'NO_KEY';
    throw err;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(DEEPSEEK_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user }
        ],
        temperature,
        max_tokens: maxTokens,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        thinking: { type: 'disabled' }
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`DeepSeek 返回 ${res.status}: ${body.slice(0, 200)}`);
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('DeepSeek 返回内容为空');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { chat };
