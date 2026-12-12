/**
 * 数据文件读写的唯一实现：server.js、lib/recap、lib/combat 都走这里。
 *
 * - 写盘一律「先写临时文件再改名」：进程在写到一半时被杀掉，留下的也是完整的旧文件，
 *   不会是半个 JSON（下次启动读失败就会按空数据起来，再一保存就把旧数据覆盖了）。
 * - 防抖写（scheduleJson）记在 pending 里，flushPending() 能在进程退出前把它们立刻写掉。
 *   Render 每次部署都会先发 SIGTERM，不刷的话会丢掉最后 500ms 内的改动。
 * - 读失败（文件不存在 / 不是合法 JSON）返回调用方给的默认值，并打日志。
 */
const fs = require('fs');
const path = require('path');

const DEBOUNCE_MS = 500;
/** filePath → { timer, serialize }：还没落盘的防抖写 */
const pending = new Map();

function readText(file, fallback = '') {
  try {
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  } catch (err) {
    console.error(`读取 ${file} 失败:`, err);
  }
  return fallback;
}

function readJson(file, fallback) {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(`读取 ${file} 失败:`, err);
  }
  return fallback;
}

/**
 * 原子写：写到同目录的临时文件再 rename（同一文件系统上 rename 是原子的）。
 * @returns {Error|null} 失败时返回错误（已打日志），成功返回 null
 */
function writeText(file, content) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, file);
    return null;
  } catch (err) {
    console.error(`保存 ${file} 失败:`, err);
    return err;
  }
}

/**
 * @param {{pretty?: boolean}} [opts] pretty：缩进两格（给人会去翻的小文件用；大文件和高频写的保持紧凑）
 * @returns {Error|null}
 */
function writeJson(file, data, opts = {}) {
  return writeText(file, JSON.stringify(data, null, opts.pretty ? 2 : undefined));
}

/**
 * 防抖写：500ms 内的多次调用只落盘最后一次。数据在真正写的那一刻才取，
 * 所以传「取数据的函数」而不是数据本身（例如撤销会把 gameState.world 整个换掉）。
 * @param {() => any} getData
 * @param {{pretty?: boolean}} [opts]
 */
function scheduleJson(file, getData, opts = {}) {
  const serialize = () => JSON.stringify(getData(), null, opts.pretty ? 2 : undefined);
  clearTimeout(pending.get(file)?.timer);
  const timer = setTimeout(() => {
    pending.delete(file);
    writeText(file, serialize());
  }, DEBOUNCE_MS);
  pending.set(file, { timer, serialize });
}

/** 立刻写掉所有还在防抖里的文件（进程退出前调用） */
function flushPending() {
  for (const [file, { timer, serialize }] of pending) {
    clearTimeout(timer);
    writeText(file, serialize());
  }
  pending.clear();
}

module.exports = { readText, readJson, writeText, writeJson, scheduleJson, flushPending };
