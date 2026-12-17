/**
 * Devin 简体中文 —— 扩展运行时
 *
 * 四层落地，全程幂等：
 *   1) 语言包层：把合并版 main.i18n.json（官方译文 + 本插件补齐的缺口）写进已安装的
 *      官方 zh-hans 语言包。VS Code 在同一 locale 下按扩展顺序合并 translations，
 *      官方包 ms-ceintl.* 排序在后会把我们的 vscode bundle 盖掉，所以必须硬覆盖。
 *   2) 扩展贡献点层：Devin 内置的 5 个扩展（windsurf / windsurf-dev-containers /
 *      windsurf-remote-*）把命令标题与设置说明硬编码在 package.json 里，且没有
 *      package.nls*.json，语言包机制无效。这里写 package.nls.json + package.nls.zh-cn.json，
 *      并把 package.json 的字符串换成 %key%。
 *   3) webapp i18next 层：Agent UI（out/vs/workbench/devin-webapp-host/）自建 i18next，
 *      只有 en/ja/pt/es 没有 zh。把中文按英文 key 深合并进它的 en 资源。
 *   4) DOM 层：往 workbench.html / sessions.html 注入 devin-zh-dom.js，
 *      覆盖运行时数据拼出来的文案（Agent 侧边栏、会话窗口、菜单）。
 *
 * 第 2/3 层会改到 product.json.checksums 里的文件，所以每次写完都同步哈希，
 * 避免 Devin 启动时报「安装似乎损坏」。
 */
'use strict';
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const childProcess = require('child_process');

const TAG = '[devin-zh]';
const log = (...a) => console.log(TAG, ...a);
const BACKUP_ROOT = path.join(process.env.DEVIN_HOME || path.join(os.homedir(), '.devin'), 'devin-zh-backups');

// 需要注入 DOM 翻译器的窗口
const PAGES = [
  ['out/vs/code/electron-browser/workbench/workbench.html', './workbench.js'],
  ['out/vs/sessions/electron-browser/sessions.html', './sessions.js'],
];

// Devin 内置扩展：package.json 里的贡献点需要 %key% 化
const EXT_FAMILY = [
  'windsurf',
  'windsurf-dev-containers',
  'windsurf-remote-devin',
  'windsurf-remote-openssh',
  'windsurf-remote-wsl',
];

// ───────────────────────── 环境探测 ─────────────────────────
// DEVIN_INSTALL / DEVIN_HOME 供 tools/verify_layers.js 指向沙盒副本；
// 正常使用时留空，走标准探测。
function devinHome() {
  return process.env.DEVIN_HOME || path.join(os.homedir(), '.devin');
}

function findDevinInstall() {
  const app = vscode.env && vscode.env.appRoot;
  if (process.platform === 'darwin') {
    const cands = [
      process.env.DEVIN_INSTALL,
      app && path.resolve(app, '..', '..'),
      '/Applications/Devin.app/Contents',
      path.join(os.homedir(), 'Applications', 'Devin.app', 'Contents'),
    ];
    for (const c of cands) {
      if (!c) continue;
      const inst = c.endsWith('.app') ? path.join(c, 'Contents') : c;
      if (fs.existsSync(path.join(inst, 'Resources', 'app', 'product.json'))) return inst;
    }
  }
  const cands = [
    process.env.DEVIN_INSTALL,
    app && path.resolve(app, '..', '..'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Devin'),
    'C:\\Program Files\\Devin',
  ];
  for (const c of cands) {
    if (c && fs.existsSync(path.join(c, 'Devin.exe'))) return c;
  }
  return null;
}

function devinApp(inst) {
  const mac = path.join(inst, 'Resources', 'app');
  return fs.existsSync(mac) ? mac : path.join(inst, 'resources', 'app');
}

function findLangpack() {
  const root = path.join(devinHome(), 'extensions');
  if (!fs.existsSync(root)) return null;
  for (const d of fs.readdirSync(root)) {
    if (/language-pack-zh-hans/.test(d)) {
      const p = path.join(root, d);
      if (fs.existsSync(path.join(p, 'translations', 'main.i18n.json'))) return p;
    }
  }
  return null;
}

function sha256b64(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('base64').replace(/=+$/, '');
}

function sameFile(a, b) {
  try {
    if (!fs.existsSync(a) || !fs.existsSync(b)) return false;
    if (fs.statSync(a).size !== fs.statSync(b).size) return false;
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch { return false; }
}

function sameJson(a, b) {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch { return false; }
}

function backup(p) {
  // Full paths distinguish the five built-in package.json files.
  const d = path.join(BACKUP_ROOT, 'files-v2');
  fs.mkdirSync(d, { recursive: true });
  const index = path.join(d, 'manifest.json');
  const entries = fs.existsSync(index) ? JSON.parse(fs.readFileSync(index, 'utf8')) : {};
  if (Object.prototype.hasOwnProperty.call(entries, p)) return;
  const dst = path.join(d, crypto.createHash('sha256').update(p).digest('hex'));
  const exists = fs.existsSync(p);
  if (exists) fs.copyFileSync(p, dst);
  entries[p] = exists ? dst : null;
  writeJson(index, entries);
}

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function writeJson(p, obj) {
  fs.writeFileSync(p, JSON.stringify(obj, null, '\t'), 'utf8');
}

// ───────────────────────── 第 1 层：语言包落地 ─────────────────────────
function applyLanguagePack(ctx) {
  const lp = findLangpack();
  if (!lp) {
    log('未检测到官方中文语言包 —— VSIX 自带的 localizations 会直接生效。');
    return { langpack: false, changed: false };
  }
  const src = path.join(ctx.extensionPath, 'translations', 'main.i18n.json');
  const dst = path.join(lp, 'translations', 'main.i18n.json');
  let changed = false;

  if (!sameFile(src, dst)) {
    backup(dst);
    fs.copyFileSync(src, dst);
    log('已写入合并版 main.i18n.json');
    changed = true;
  }

  // windsurf 扩展的贡献点 bundle（兼容只认语言包、不认 package.nls 的旧路径）
  const wsSrc = path.join(ctx.extensionPath, 'translations', 'extensions', 'windsurf.i18n.json');
  const wsDst = path.join(lp, 'translations', 'extensions', 'windsurf.i18n.json');
  if (fs.existsSync(wsSrc) && !sameFile(wsSrc, wsDst)) {
    backup(wsDst);
    fs.mkdirSync(path.dirname(wsDst), { recursive: true });
    fs.copyFileSync(wsSrc, wsDst);
    log('已写入 windsurf.i18n.json');
    changed = true;
  }

  // 在语言包清单里注册 windsurf bundle（幂等）
  const pkgPath = path.join(lp, 'package.json');
  try {
    const pkg = readJson(pkgPath);
    const locs = pkg && pkg.contributes && pkg.contributes.localizations;
    if (Array.isArray(locs) && locs[0]) {
      locs[0].translations = locs[0].translations || [];
      if (!locs[0].translations.some((t) => t.id === 'windsurf')) {
        backup(pkgPath);
        locs[0].translations.push({
          id: 'windsurf',
          path: './translations/extensions/windsurf.i18n.json',
        });
        writeJson(pkgPath, pkg);
        log('已在语言包清单注册 windsurf bundle');
        changed = true;
      }
    }
  } catch (e) { log('注册 bundle 失败:', e.message); }

  return { langpack: true, changed };
}

// ───────────────────────── 第 2 层：内置扩展贡献点 ─────────────────────────
function setByPath(obj, parts, value) {
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (cur[k] === undefined || cur[k] === null) return false;
    cur = cur[k];
  }
  const last = parts[parts.length - 1];
  if (cur[last] === undefined) return false;
  cur[last] = value;
  return true;
}

function getByPath(obj, parts) {
  let cur = obj;
  for (const k of parts) {
    if (cur === undefined || cur === null) return undefined;
    cur = cur[k];
  }
  return cur;
}

function applyExtensionManifests(ctx) {
  const inst = findDevinInstall();
  if (!inst) return { ext: false, changed: false };

  const planPath = path.join(ctx.extensionPath, 'assets', 'ext-manifest.json');
  const enPath = path.join(ctx.extensionPath, 'assets', 'ext-manifest.en.json');
  const zhPath = path.join(ctx.extensionPath, 'assets', 'ext-manifest.zh.json');
  const plan = readJson(planPath);
  const enMap = readJson(enPath);
  const zhMap = readJson(zhPath);
  if (!plan || !enMap) { log('缺少 ext-manifest 产物，跳过扩展贡献点层'); return { ext: false, changed: false }; }

  const extRoot = path.join(devinApp(inst), 'extensions');
  let changed = false;

  for (const name of EXT_FAMILY) {
    const entries = plan[name];
    if (!Array.isArray(entries) || !entries.length) continue;
    const dir = path.join(extRoot, name);
    const pkgPath = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;

    const pkg = readJson(pkgPath);
    if (!pkg) continue;

    // 2a) 两个 nls 文件
    const nlsEn = {};
    const nlsZh = {};
    for (const e of entries) {
      const en = enMap[e.key];
      if (typeof en !== 'string') continue;
      nlsEn[e.key] = en;
      const zh = zhMap[e.key];
      if (typeof zh === 'string') nlsZh[e.key] = zh;
    }
    const pEn = path.join(dir, 'package.nls.json');
    const pZh = path.join(dir, 'package.nls.zh-cn.json');
    if (!sameJson(readJson(pEn), nlsEn)) {
      backup(pEn);
      writeJson(pEn, nlsEn);
      changed = true;
    }
    if (!sameJson(readJson(pZh), nlsZh)) {
      backup(pZh);
      writeJson(pZh, nlsZh);
      changed = true;
    }

    // 2b) package.json 里的字符串换成 %key%
    let dirty = false;
    for (const e of entries) {
      const cur = getByPath(pkg, e.path);
      if (typeof cur !== 'string') continue;
      if (cur === '%' + e.key + '%') continue;
      if (setByPath(pkg, e.path, '%' + e.key + '%')) dirty = true;
    }
    if (dirty) {
      backup(pkgPath);
      writeJson(pkgPath, pkg);
      log('已本地化扩展贡献点: ' + name + ' (' + entries.length + ' 个字段)');
      changed = true;
    }
  }
  return { ext: true, changed };
}

// ───────────────────────── 第 3 层：webapp i18next ─────────────────────────
// webapp-host 的 i18n 入口在 entry-host-*.js / chunk-entry-host-*.js。不同 Devin
// 版本的 chunk 名、混淆变量与初始化守卫都会变：
//   3.11  Mt.isInitialized||Eu()，资源根 mu
//   3.14  at.isInitialized||Jd()，资源根 mu
//   3.17  pt.isInitialized||Kf()，资源根 nd
// 因此不再硬编码锚点，而是从 chunk 里自动探测：
//   1) 用 `<I>.isInitialized||<FN>()` 找初始化守卫；
//   2) 在所有 `function FN(` 定义里挑函数体含 `{en:{translation:` 的那个
//      （3.17 同 chunk 的 React 内部代码也有同名 Kf 诱饵）；
//   3) 从 resources 初始化里提取英文资源根（直接引用 nd/mu，或伪 locale 三元里的 mu）。
//
// 必须往资源根上合并中文，不能在 init 之后调 addResourceBundle —— i18next 的
// initAsync 默认 true，init 完成时用 resources 覆盖已有 bundle，后加的会被吃掉。
// 载荷用 `ROOT&&(Object.assign(...),...)` 包裹：即使注入点执行时根对象尚未赋值，
// 也只会跳过合并，不会让整条初始化链抛错。3.17 实测 WV() 调用前 Xf()→ad() 已给 nd 赋值。
const WEBAPP_DIR = 'out/vs/workbench/devin-webapp-host';
const HOST_MARK = '/*devin-zh*/';
const HOST_END = '/*/devin-zh*/';
const GUARD_RE = /([A-Za-z_$][\w$]*)\.isInitialized\|\|([A-Za-z_$][\w$]*)\(\)/g;
const RESOURCE_RE = /\{en:\{translation:(?:[\w$]+\?JSON\.parse\(JSON\.stringify\(([\w$]+)\)\):)?([\w$]+)/;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function guardAnchorIn(s) {
  GUARD_RE.lastIndex = 0;
  const m = GUARD_RE.exec(s);
  return m ? m[1] + '.isInitialized||' + m[2] + '()' : null;
}

function detectHostInSource(s, chunk) {
  GUARD_RE.lastIndex = 0;
  let m;
  while ((m = GUARD_RE.exec(s))) {
    const instance = m[1];
    const fn = m[2];
    const needle = 'function ' + fn + '(';
    let at = 0;
    while ((at = s.indexOf(needle, at)) >= 0) {
      const body = s.slice(at, at + 800);
      if (body.includes('{en:{translation:')) {
        const r = RESOURCE_RE.exec(body);
        if (r) {
          return {
            chunk,
            anchor: instance + '.isInitialized||' + fn + '()',
            root: r[1] || r[2],
          };
        }
      }
      at += needle.length;
    }
  }
  return null;
}

function findHostTarget(app) {
  const dir = path.join(app, WEBAPP_DIR, 'assets');
  if (!fs.existsSync(dir)) return null;
  for (const f of fs.readdirSync(dir)) {
    if (!(f.startsWith('entry-host-') || f.startsWith('chunk-entry-host-')) || !f.endsWith('.js')) continue;
    const p = path.join(dir, f);
    try {
      const found = detectHostInSource(fs.readFileSync(p, 'utf8'), p);
      if (found) return found;
    } catch { }
  }
  return null;
}

/**
 * 生成注入片段：把中文逐命名空间合并进资源根。
 *
 * resources 的形状是 `{ ns: { "点号key": 文案 } }` —— 只有**两层**，
 * 第二层的 key 是带点号的扁平字符串（`"general.openEditorSettings.label"`），
 * 不是嵌套对象。所以「深合并」等于「对每个命名空间各做一次 Object.assign」，
 * 不需要递归函数：
 *
 *   Object.assign(ROOT["settings"]||(ROOT["settings"]={}), {…}),
 *   Object.assign(ROOT["sidebar"]||(ROOT["sidebar"]={}), {…})
 *
 * 这样既覆盖中文，又保留该命名空间里未被翻译的英文 key。
 * 用递归函数会踩两个坑：`function` 声明不能出现在逗号表达式里（语法错误），
 * 以及把点号 key 当路径展开会破坏原有结构。
 */
function makePayload(zh, root) {
  const parts = [];
  for (const ns of Object.keys(zh)) {
    // 命名空间名本身是安全标识符时用 .x，否则用 ["x"]
    const init = /^[A-Za-z_$][\w$]*$/.test(ns)
      ? root + '.' + ns + '||(' + root + '.' + ns + '={})'
      : root + '[' + JSON.stringify(ns) + ']||(' + root + '[' + JSON.stringify(ns) + ']={})';
    parts.push('Object.assign(' + init + ',' + JSON.stringify(zh[ns]) + ')');
  }
  return HOST_MARK + root + '&&(' + parts.join(',') + ')' + HOST_END;
}

function stripAnchorTrailingComma(source, anchor) {
  if (!anchor) return source;
  return source.replace(new RegExp(escapeRegExp(anchor) + ',(\\s*\\})', 'g'),
    function (_m, tail) { return anchor + tail; });
}

// 用当前 Electron/Node 对完整 ES module 做语法检查。先在临时文件验证，失败则不碰原 chunk。
function webappSyntaxError(source) {
  const tmp = path.join(os.tmpdir(), 'devin-zh-webapp-' + process.pid + '-' + Date.now() + '.mjs');
  try {
    fs.writeFileSync(tmp, source, 'utf8');
    const r = childProcess.spawnSync(process.execPath, ['--check', tmp], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'ignore', windowsHide: true,
    });
    if (r.error) return r.error.message;
    if (r.status !== 0) return 'node --check exited ' + r.status;
    return null;
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { }
  }
}

function writeValidWebappChunk(chunk, source) {
  const error = webappSyntaxError(source);
  if (error) {
    log('webapp 语法检查失败，已放弃写入: ' + error);
    return false;
  }
  fs.writeFileSync(chunk, source, 'utf8');
  return true;
}

function applyWebappI18n(ctx) {
  const inst = findDevinInstall();
  if (!inst) return { webapp: false, changed: false };
  const app = devinApp(inst);

  const zh = readJson(path.join(ctx.extensionPath, 'assets', 'webapp-i18n.json'));
  if (!zh) { log('缺少 webapp-i18n.json，跳过 webapp 层'); return { webapp: false, changed: false }; }

  const target = findHostTarget(app);
  if (!target) {
    log('未找到 webapp-host 的 i18n 入口（Devin 版本可能已变更），跳过 webapp 层');
    return { webapp: false, changed: false };
  }
  const chunk = target.chunk;
  const payload = makePayload(zh, target.root);

  let s = fs.readFileSync(chunk, 'utf8');

  // 已有载荷：按位置整体替换（旧式 addResourceBundle 的也走这里，会被换成新形态）
  const a0 = s.indexOf(HOST_MARK);
  const b0 = s.indexOf(HOST_END);
  if (a0 >= 0 && b0 > a0) {
    const old = s.slice(a0, b0 + HOST_END.length);
    if (old === payload && !webappSyntaxError(s)) return { webapp: true, changed: false };
    backup(chunk);
    // 旧式载荷形如 `/*devin-zh*/Mt.isInitialized||Eu(),Mt.addResourceBundle(…)`，
    // 锚点被吞进了载荷里 —— 先整体摘掉，再补回锚点，最后把新载荷插到锚点之前。
    // 新形态把分隔逗号写在 HOST_END 之外（`payload + ',' + anchor`）。锚点不在载荷内时，
    // 这个逗号是注入时加的，必须随载荷一起摘掉。否则守卫若在 `;`、`return `、`(`、`&&`
    // 或带空白的 `{` 之后，升级会留下 `;,/*devin-zh*/` 这类孤立逗号，node --check 失败
    // 并放弃更新。旧式载荷把锚点吞在内部，HOST_END 后的逗号属于原文件，不能吃掉。
    const end0 = b0 + HOST_END.length + (!guardAnchorIn(old) && s[b0 + HOST_END.length] === ',' ? 1 : 0);
    let next = s.slice(0, a0) + s.slice(end0);
    const redetected = detectHostInSource(next, chunk);
    let anchor = redetected && redetected.anchor;
    if (!anchor) {
      // 锚点原本在载荷内部，摘掉后需要补回。用同一守卫正则从旧载荷里恢复，
      // 再退回闭包尾 `cL=s(),` 定位。
      const guard = guardAnchorIn(old);
      if (guard) {
        const near = next.slice(Math.max(0, a0 - 60), a0);
        if (/cL=s\(\),$/.test(near)) {
          next = next.slice(0, a0) + guard + ',' + next.slice(a0);
        } else {
          next = next.replace(/(cL=s\(\),)\s*/, '$1' + guard + ',');
        }
        anchor = guardAnchorIn(next) || guard;
      }
    }
    if (anchor) {
      const at2 = next.indexOf(anchor);
      // 摘掉旧载荷后，载荷原本占据的表达式位置可能只剩一个孤立的分隔逗号
      // （`function wR(){,at.isInitialized||Jd()}` —— 1.2.x 的旧式插入把载荷放在
      // 锚点前、用逗号分隔；摘掉载荷后 `wR(){,` 就是块首孤立逗号，语法错误）。
      // 插入新载荷前先把这个逗号摘掉：块首（`{` 之后）的逗号不是合法表达式分隔符。
      if (next[at2 - 1] === ',' && next[at2 - 2] === '{') {
        next = next.slice(0, at2 - 1) + next.slice(at2);
      }
      const at3 = next.indexOf(anchor);
      next = next.slice(0, at3) + payload + ',' + next.slice(at3);
      // 旧载荷两侧原本各有一个表达式分隔逗号；整体摘掉再插入会留下 `,,/*devin-zh*/`。
      // 只收敛注入点处的重复逗号，不改其它代码。
      next = next.replace(/,(?:\s*,)+\s*\/\*devin-zh\*\//g, ',' + HOST_MARK);
      // 锚点原本紧跟的逗号可能变成尾逗号（`…,pt.isInitialized||Kf(),}`），必须收敛，
      // 否则整个 chunk 语法错误、Devin 起不来。
      next = stripAnchorTrailingComma(next, anchor);
    }
    if (!writeValidWebappChunk(chunk, next)) return { webapp: false, changed: false };
    log('已更新 webapp 中文资源（' + Object.keys(zh).length + ' 个命名空间根，资源根 ' + target.root + '）');
    return { webapp: true, changed: true };
  }

  const anchor = target.anchor;
  const at = s.indexOf(anchor);
  if (at < 0) return { webapp: false, changed: false };
  backup(chunk);
  // 必须插在锚点**之前**：Object.assign 先改资源根，init 守卫函数的 init
  // 才会把中文一并注册。插在之后则 init 已用旧资源完成，改根对象不再影响已注册的 resources。
  s = s.slice(0, at) + payload + ',' + s.slice(at);
  s = stripAnchorTrailingComma(s, anchor);
  // 语法自检：写坏 chunk 会让 Devin 起不来，宁可跳过也不落盘
  if (!writeValidWebappChunk(chunk, s)) return { webapp: false, changed: false };
  log('已注入 webapp 中文资源（' + Object.keys(zh).length + ' 个命名空间根，资源根 ' + target.root + '）');
  return { webapp: true, changed: true };
}

// ───────────────────────── 第 4 层：DOM 翻译器 ─────────────────────────
function applyDomLayer(ctx) {
  const inst = findDevinInstall();
  if (!inst) { log('未找到 Devin 安装目录，跳过 DOM 层'); return { dom: false, changed: false }; }
  const app = devinApp(inst);
  const runtimeSrc = path.join(ctx.extensionPath, 'dist', 'devin-zh-dom.js');
  const productPath = path.join(app, 'product.json');
  const product = readJson(productPath);

  let changed = false;
  for (const [rel, anchor] of PAGES) {
    const html = path.join(app, rel);
    if (!fs.existsSync(html)) continue;
    const jsName = 'devin-zh-dom.js';
    const jsDst = path.join(path.dirname(html), jsName);

    if (!sameFile(runtimeSrc, jsDst)) {
      try {
        backup(jsDst);
        fs.writeFileSync(jsDst, fs.readFileSync(runtimeSrc));
        log('已写入 ' + rel.replace(/\/[^/]+$/, '/') + jsName);
        changed = true;
      } catch (e) { log('写入运行时失败:', e.message); continue; }
    }

    let s = '';
    try { s = fs.readFileSync(html, 'utf8'); } catch { continue; }
    const tag = '<script src="./' + jsName + '"></script>';
    if (!s.includes(tag)) {
      const a = '<script src="' + anchor + '" type="module"></script>';
      if (!s.includes(a)) { log('HTML 锚点缺失: ' + rel); continue; }
      backup(html);
      fs.writeFileSync(html, s.replace(a, tag + '\n\t' + a), 'utf8');
      log('已注入 script 标签: ' + rel);
      changed = true;
    }
  }

  // 同步 checksums：受保护文件被改过就必须更新哈希，否则启动时告警
  if (product && product.checksums) {
    let dirty = false;
    for (const key of Object.keys(product.checksums)) {
      const p = path.join(app, 'out', key);
      if (!fs.existsSync(p)) continue;
      const h = sha256b64(p);
      if (product.checksums[key] !== h) { product.checksums[key] = h; dirty = true; }
    }
    if (dirty) {
      try {
        backup(productPath);
        writeJson(productPath, product);
        log('已同步 product.json.checksums');
        changed = true;
      } catch (e) { log('同步 checksums 失败:', e.message); }
    }
  }
  return { dom: true, changed };
}

// ───────────────────────── 状态 ─────────────────────────
function collectStatus(ctx) {
  const inst = findDevinInstall();
  const lp = findLangpack();
  const out = [];
  out.push('Devin 安装目录 : ' + (inst || '未找到'));
  out.push('官方中文语言包 : ' + (lp || '未找到（将使用 VSIX 自带 localizations）'));

  if (lp) {
    try {
      const c = readJson(path.join(lp, 'translations', 'main.i18n.json')).contents;
      let n = 0;
      for (const f of Object.keys(c)) n += Object.keys(c[f] || {}).length;
      out.push('语言包译文总量 : ' + n.toLocaleString());
    } catch { }
  }

  if (inst) {
    const app = devinApp(inst);

    // 扩展贡献点：package.json 存在 %key% 引用，且每个引用在 zh-cn 表里有译文
    let extOk = 0, extTotal = 0;
    for (const name of EXT_FAMILY) {
      const dir = path.join(app, 'extensions', name);
      const pkgPath = path.join(dir, 'package.json');
      if (!fs.existsSync(pkgPath)) continue;
      extTotal++;
      const zh = readJson(path.join(dir, 'package.nls.zh-cn.json'));
      const s = JSON.stringify(readJson(pkgPath) || {});
      const refs = s.match(/%([\w.-]{6,})%/g) || [];
      const ok = zh && refs.length > 0 && refs.every((r) => typeof zh[r.slice(1, -1)] === 'string');
      if (ok) extOk++;
    }
    if (extTotal) out.push('扩展贡献点汉化 : ' + extOk + ' / ' + extTotal);

    // webapp i18next
    const target = findHostTarget(app);
    const chunk = target && target.chunk;
    let wa = false;
    try { wa = !!(chunk && fs.readFileSync(chunk, 'utf8').includes(HOST_MARK)); } catch { }
    out.push('Agent UI i18next : ' + (chunk ? (wa ? '✓ 已注入' : '✗ 未注入') + '（资源根 ' + target.root + '）' : '未找到入口'));

    // DOM
    for (const [rel] of PAGES) {
      let ok = false;
      try { ok = fs.readFileSync(path.join(app, rel), 'utf8').includes('devin-zh-dom.js'); } catch { }
      out.push('DOM 注入 ' + (rel.includes('sessions') ? 'Sessions 窗口' : '主窗口') + ' : ' + (ok ? '✓' : '✗'));
    }

    // checksums
    try {
      const prod = readJson(path.join(app, 'product.json'));
      let ok = 0, bad = 0;
      for (const [k, exp] of Object.entries(prod.checksums || {})) {
        const p = path.join(app, 'out', k);
        if (!fs.existsSync(p)) { bad++; continue; }
        (sha256b64(p) === exp ? ok++ : bad++);
      }
      out.push('完整性校验自洽 : ' + ok + ' / ' + (ok + bad) + (bad === 0 ? '  ✓ 不会告警' : '  ✗ 有 ' + bad + ' 项不一致'));
    } catch { }
  }
  return out;
}

// Devin 的 webapp 在窗口挂载时就把 i18n chunk 编进内存，而扩展激活
// （onStartupFinished）晚于挂载 —— 注入只改磁盘，本轮会话仍是英文。
// 自愈：本轮启动时若发生过任何写入（说明页面加载早于注入），自动重载窗口一次，
// 让页面重新从磁盘读 chunk。防循环：注入落盘后，重载前后的两次激活里第二次
// 必然 changed=false（幂等），不会再次触发；globalState 兜底记录「本扩展宿主
// 会话已重载过」，避免文件系统时序异常下的重复重载。
function healWindowReload(context, changed) {
  if (!changed) return;
  const key = 'devinZhReloadedFor';
  const sid = 'session-' + process.pid;
  let reloadedFor = null;
  try { reloadedFor = context.globalState.get(key); } catch { }
  if (reloadedFor === sid) return;
  try { context.globalState.update(key, sid); } catch { }
  log('本轮启动发生了注入，自动重载窗口使界面生效。');
  vscode.window.showInformationMessage(
    'Devin 简体中文已就绪，正在重载窗口使其生效。', '知道了'
  ).then(() => { }, () => { });
  setTimeout(() => {
    vscode.commands.executeCommand('workbench.action.reloadWindow').then(() => { }, () => { });
  }, 1500);
}

// ───────────────────────── 激活 ─────────────────────────
function activate(context) {
  const ctx = { extensionPath: context.extensionPath };
  log('扩展已激活, 路径 =', context.extensionPath);

  const MISSING_INSTALL_MSG =
    '未找到 Devin 安装目录，扩展贡献点、Agent UI 和 DOM 汉化已跳过。若安装在非默认路径，请将环境变量 DEVIN_INSTALL 设置为 Devin 安装目录后重启。';

  const run = (silent) => {
    let changed = false;
    const installMissing = !findDevinInstall();
    // 启动时提示一次；手动重新应用由命令给出单一结果，避免「已跳过」后又说「已是最新」。
    if (installMissing && silent) {
      vscode.window.showWarningMessage(MISSING_INSTALL_MSG).then(() => { }, () => { });
    }
    const steps = [
      ['语言包', applyLanguagePack],
      ['扩展贡献点', applyExtensionManifests],
      ['webapp i18next', applyWebappI18n],
      ['DOM', applyDomLayer],
    ];
    for (const [name, fn] of steps) {
      try {
        const r = fn(ctx);
        if (r && r.changed) changed = true;
      } catch (e) {
        log(name + ' 层失败:', e.message);
      }
    }
    if (changed && !installMissing) {
      log('汉化已落地 —— 窗口将自动重载以生效。');
    } else if (changed && installMissing) {
      log('语言包已更新；未找到 Devin 安装目录，其余层已跳过。');
    } else if (!silent && !installMissing) {
      log('汉化已是最新状态，无需改动。');
    }
    return { changed, installMissing };
  };

  // 启动注入：若发生在窗口挂载之后，自动重载窗口自愈（详见 healWindowReload）。
  // 手动 run(false)（devin-zh.apply 命令）不自动重载，仍提示用户手动重启。
  const startup = run(true);
  healWindowReload(context, startup.changed);

  context.subscriptions.push(
    vscode.commands.registerCommand('devin-zh.status', async () => {
      const lines = collectStatus(ctx);
      log('状态:\n' + lines.join('\n'));
      await vscode.window.showInformationMessage('Devin 中文状态：' + lines.join(' | '), { modal: true }, '确定');
    }),
    vscode.commands.registerCommand('devin-zh.apply', async () => {
      const { changed, installMissing } = run(false);
      if (installMissing) {
        await vscode.window.showWarningMessage(
          changed ? ('语言包已更新。' + MISSING_INSTALL_MSG) : MISSING_INSTALL_MSG);
        return;
      }
      await vscode.window.showInformationMessage(
        changed ? '已重新应用汉化，请重启 Devin。' : '汉化已是最新，无需改动。');
    }),
    vscode.commands.registerCommand('devin-zh.uninstall', async () => {
      const index = path.join(BACKUP_ROOT, 'files-v2', 'manifest.json');
      if (!fs.existsSync(index)) {
        vscode.window.showWarningMessage('没有找到包含完整路径的备份，无法安全自动回滚。旧版 vsix-* 备份请勿混用，必要时重新安装 Devin。');
        return;
      }
      const pick = await vscode.window.showWarningMessage(
        '将从备份还原文件并卸载本插件。请勿在 Devin 已升级后还原旧版本备份。继续？', { modal: true }, '回滚', '取消');
      if (pick !== '回滚') return;

      const entries = JSON.parse(fs.readFileSync(index, 'utf8'));
      for (const b of Object.values(entries)) {
        if (b && !fs.existsSync(b)) {
          await vscode.window.showWarningMessage('备份文件缺失，未执行回滚: ' + b);
          return;
        }
      }
      for (const [t, b] of Object.entries(entries)) {
        try {
          if (b) fs.copyFileSync(b, t);
          else if (fs.existsSync(t)) fs.unlinkSync(t);
          log('已还原 ' + t);
        } catch (e) {
          await vscode.window.showWarningMessage('还原失败 ' + t + ': ' + e.message);
          return;
        }
      }
      await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', 'devin-zh.devin-zh-hans');
      await vscode.window.showInformationMessage('已回滚并卸载扩展，请重启 Devin。');
    })
  );
}

function deactivate() { }

module.exports = { activate, deactivate };
