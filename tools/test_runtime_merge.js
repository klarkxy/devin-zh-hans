/**
 * test_runtime_merge.js — 真正在 Node 里模拟 webapp 的 i18next 初始化，验证中文能查到
 *
 * 证明注入后的逗号表达式会先改写自动探测到的资源根（3.11/3.14 为 mu，3.17 为 nd），
 * init 随后把中文注册进 resources；未覆盖的英文 key 不丢。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP = (() => {
  const c = [process.env.DEVIN_INSTALL,
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Devin'), 'C:\\Program Files\\Devin'];
  for (const p of c) if (p && fs.existsSync(path.join(p, 'Devin.exe'))) return p;
  return null;
})();

const chunkDir = path.join(APP, 'resources', 'app', 'out', 'vs', 'workbench',
  'devin-webapp-host', 'assets');
const GUARD_RE = /([A-Za-z_$][\w$]*)\.isInitialized\|\|([A-Za-z_$][\w$]*)\(\)/g;
const RESOURCE_RE = /\{en:\{translation:(?:[\w$]+\?JSON\.parse\(JSON\.stringify\(([\w$]+)\)\):)?([\w$]+)/;
function detectHost(source, chunk) {
  GUARD_RE.lastIndex = 0;
  let m;
  while ((m = GUARD_RE.exec(source))) {
    const needle = 'function ' + m[2] + '(';
    let at = 0;
    while ((at = source.indexOf(needle, at)) >= 0) {
      const body = source.slice(at, at + 800);
      if (body.includes('{en:{translation:')) {
        const r = RESOURCE_RE.exec(body);
        if (r) return { chunk, anchor: m[1] + '.isInitialized||' + m[2] + '()', root: r[1] || r[2] };
      }
      at += needle.length;
    }
  }
  return null;
}

let host = null;
for (const f of fs.readdirSync(chunkDir)) {
  if (!(f.startsWith('entry-host-') || f.startsWith('chunk-entry-host-')) || !f.endsWith('.js')) continue;
  const p = path.join(chunkDir, f);
  host = detectHost(fs.readFileSync(p, 'utf8'), p);
  if (host) break;
}
if (!host) throw new Error('未找到 webapp i18n 入口');
console.log('入口: ' + path.basename(host.chunk) + ' / 锚点 ' + host.anchor + ' / 资源根 ' + host.root);

// ── 1. 载荷直接用当前产物（不依赖安装目录里的历史形态）──
const zhPath = path.join(__dirname, '..', 'assets', 'webapp-i18n.json');
const zh = JSON.parse(fs.readFileSync(zhPath, 'utf8'));
console.log('载荷: ' + Object.keys(zh).length + ' 个命名空间, '
  + Object.values(zh).reduce((a, o) => a + Object.keys(o).length, 0) + ' 条');

// ── 2. 模拟 Devin 的英文资源根。只用截图里出现过的 key 造一个最小对象。 ──
const rootObject = {
  sidebar: {
    automations: 'Automations',
    recent: 'Recent',
    security: 'Security',
    wiki: 'Wiki',
    review: 'Review',
    customize: 'Customize',
  },
  composerTips: {
    sidebar: 'Tip: Hide or show the sidebar (<shortcut/>)',
    newSession: 'Tip: Start a new session (<shortcut/>)',
    sessionNav: 'Tip: Move between sessions (<up/> / <down/>)',
  },
  nav: { newSession: 'New session', security: 'Security' },
  settings: { highContrast: 'High contrast mode', uiFont: 'Interface font' },
};

// ── 3. 执行注入语句（与 extension.js 的 makePayload 同形）──
function payloadSource(root) {
  const parts = [];
  for (const ns of Object.keys(zh)) {
    const init = /^[A-Za-z_$][\w$]*$/.test(ns)
      ? root + '.' + ns + '||(' + root + '.' + ns + '={})'
      : root + '[' + JSON.stringify(ns) + ']||(' + root + '[' + JSON.stringify(ns) + ']={})';
    parts.push('Object.assign(' + init + ',' + JSON.stringify(zh[ns]) + ')');
  }
  return root + '&&(' + parts.join(',') + ')';
}
const context = {};
context[host.root] = rootObject;
const stmt = payloadSource(host.root);
vm.runInNewContext(stmt, context);

// ── 4. 模拟 i18next 的 key 查找：优先匹配最长命名空间，其余点号保留在扁平 key 中 ──
function t(key) {
  const parts = key.split('.');
  for (let i = parts.length - 1; i > 0; i--) {
    const ns = parts.slice(0, i).join('.');
    if (!rootObject[ns]) continue;
    const value = rootObject[ns][parts.slice(i).join('.')];
    if (typeof value === 'string') return value;
  }
  return key;
}

const cases = [
  ['sidebar.automations', '自动化'],
  ['sidebar.recent', '最近'],
  ['nav.security', '安全'],
  ['composerTips.sidebar', '提示：隐藏或显示侧边栏'],
  ['composerTips.agentLocation', '提示：在云端或本机上运行 Devin'],
  ['composerTips.newSession', '提示：开始新会话'],
  ['nav.newSession', '新建会话'],
  ['settings.highContrast', '高对比度模式'],
  ['settings.uiFont', '界面字体'],
  ['localSettings.general.openEditorSettings.label', '打开编辑器设置'],
  ['localSettings.sections.devinTab', 'Devin 标签页'],
  ['localSettings.chisel.descriptionWithPath', '这些设置仅适用于 Devin Local'],
  ['notificationPreferences.description', '收件箱'],
  ['notificationPreferences.mobilePushFor', '将“{{name}}”推送到移动端'],
];

let pass = 0;
console.log('\n== i18next 查找验证 ==');
for (const [key, want] of cases) {
  const got = t(key);
  const ok = got.includes(want);
  if (ok) pass++;
  console.log((ok ? '✓' : '✗') + ' ' + key.padEnd(26) + ' → ' + got);
}

// ── 5. 合并完整性：载荷没覆盖到的英文 key 必须仍然存在 ──
console.log('\n== 合并完整性（未覆盖的英文 key 不能丢）==');
const zhKeys = new Set(Object.keys(zh).flatMap((ns) => Object.keys(zh[ns]).map((k) => ns + '.' + k)));
const guards = [
  ['transcript', 'someUncoveredKey', 'Untouched English'],
  ['settings', 'anotherUncoveredKey', 'Still English'],
  ['nav', 'uncoveredPlaceholder', 'Raw'],
];
for (const [ns, k, en] of guards) {
  if (zhKeys.has(ns + '.' + k)) {
    console.log('⚠ guard ' + ns + '.' + k + ' 已被载荷覆盖，需换一个');
    process.exit(1);
  }
  rootObject[ns] = rootObject[ns] || {};
  rootObject[ns][k] = en;
}
vm.runInNewContext(stmt, context);
let guardPass = 0;
for (const [ns, k, en] of guards) {
  const got = rootObject[ns] && rootObject[ns][k];
  const ok = got === en;
  if (ok) guardPass++;
  console.log((ok ? '✓' : '✗') + ' ' + (ns + '.' + k).padEnd(50) + ' → ' + got);
}

// 根对象尚未赋值时载荷不得抛错（只会跳过本轮合并）。
let safe = true;
try { vm.runInNewContext('var ' + host.root + ';' + stmt, {}); } catch { safe = false; }
console.log((safe ? '✓' : '✗') + ' 根对象未赋值时载荷不抛错');
if (safe) guardPass++;

const total = pass + guardPass;
const want = cases.length + guards.length + 1;
console.log('');
console.log(total + '/' + want + ' 通过');
process.exit(total === want ? 0 : 1);
