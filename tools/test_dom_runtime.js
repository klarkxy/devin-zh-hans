/* 验证 DOM 层保留输入内容、菜单访问键、快捷键与多义产品名，并覆盖 open shadow root。 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function FakeElement(tagName, attrs = {}) {
  this.nodeType = 1;
  this.tagName = tagName;
  this.attrs = { ...attrs };
  this.children = [];
  this.parentNode = null;
  this.parentElement = null;
  this.isContentEditable = false;
  this.shadowRoot = null;
  this.isConnected = true;
}
FakeElement.prototype.appendChild = function (child) {
  this.children.push(child);
  child.parentNode = this;
  child.parentElement = this.nodeType === 1 ? this : null;
  return child;
};
FakeElement.prototype.getAttribute = function (name) { return this.attrs[name] ?? null; };
FakeElement.prototype.setAttribute = function (name, value) { this.attrs[name] = value; };
FakeElement.prototype.matches = function (selector) {
  return selector.split(',').some((raw) => {
    const sel = raw.trim();
    if (sel === '[translate="no"]') return this.attrs.translate === 'no';
    if (sel.startsWith('.')) return String(this.attrs.class || '').split(/\s+/).includes(sel.slice(1));
    return false;
  });
};
function descendants(node, out = []) {
  for (const child of node.children || []) {
    if (child.nodeType === 1) {
      out.push(child);
      descendants(child, out);
    }
  }
  return out;
}
FakeElement.prototype.querySelectorAll = function (selector) {
  const all = descendants(this);
  if (selector === '*') return all;
  if (selector.includes('input[placeholder]')) {
    return all.filter((el) => ['INPUT', 'TEXTAREA'].includes(el.tagName) && el.attrs.placeholder);
  }
  return [];
};
FakeElement.prototype.attachShadow = function () {
  const root = {
    nodeType: 11,
    host: this,
    children: [],
    appendChild: FakeElement.prototype.appendChild,
    querySelectorAll: FakeElement.prototype.querySelectorAll,
  };
  this.shadowRoot = root;
  return root;
};

function element(tagName, attrs = {}) { return new FakeElement(tagName, attrs); }
function text(value) {
  return { nodeType: 3, nodeValue: value, parentNode: null, parentElement: null };
}

function runShadowGcTest() {
  if (typeof global.gc !== 'function') throw new Error('需要 node --expose-gc');
  function collectLocal(node, out = []) {
    for (const child of node.children || []) {
      if (child.nodeType === 3) out.push(child);
      else if (child.nodeType === 1) collectLocal(child, out);
    }
    return out;
  }
  const body = element('BODY');
  const documentElement = element('HTML');
  documentElement.appendChild(body);
  const document = {
    body,
    documentElement,
    createTreeWalker(root) {
      const nodes = collectLocal(root);
      let index = 0;
      return { nextNode() { return nodes[index++] || null; } };
    },
    addEventListener() {},
  };
  const window = {
    setTimeout() { return 1; },
    setInterval() { return 1; },
    clearInterval() {},
    requestAnimationFrame(fn) { fn(); return 1; },
  };
  const context = {
    window,
    document,
    console: { log() {} },
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    Element: FakeElement,
    MutationObserver: class {
      observe() {}
    },
    WeakSet,
    WeakRef,
    gc: global.gc,
  };
  window.MutationObserver = context.MutationObserver;
  const probe = `
function portalRef() {
  var host = new Element('DIV');
  host.isConnected = false;
  var root = host.attachShadow({ mode: 'open' });
  return new WeakRef(root);
}
function makeRefs() {
  var refs = [];
  for (var i = 0; i < 50; i++) refs.push(portalRef());
  return refs;
}
window.__shadowRefs = makeRefs();

var host = new Element('DIV');
host.isConnected = false;
var root = host.attachShadow({ mode: 'open' });
var span = new Element('SPAN');
root.appendChild(span);
var node = { nodeType: 3, nodeValue: 'Search all models', parentNode: null, parentElement: null };
span.appendChild(node);
window.__devinZhDom.rescan();
if (node.nodeValue !== 'Search all models') throw new Error('disconnected root was walked: ' + node.nodeValue);
host.isConnected = true;
window.__devinZhDom.rescan();
if (node.nodeValue !== '搜索所有模型') throw new Error('live offscreen root was dropped: ' + node.nodeValue);
`;
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '../dist/devin-zh-dom.js'), 'utf8') + '\n' + probe,
    context,
  );
  setImmediate(() => {
    try {
      global.gc();
      global.gc();
      const refs = context.window.__shadowRefs;
      let alive = 0;
      for (let i = 0; i < refs.length; i++) if (refs[i].deref()) alive++;
      if (alive !== 0) throw new Error('detached shadow roots still alive: ' + alive + '/50');
      process.exit(0);
    } catch (err) {
      console.error(err && err.stack ? err.stack : err);
      process.exit(1);
    }
  });
}

if (process.env.DEVIN_ZH_GC_CHILD === '1') {
  try {
    runShadowGcTest();
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  }
} else {

const body = element('BODY');
const documentElement = element('HTML');
documentElement.appendChild(body);

const input = element('INPUT', { placeholder: 'Search all models', value: 'User text stays unchanged' });
const editable = element('INPUT', { placeholder: 'Search all models' });
editable.isContentEditable = true;
body.appendChild(input);
body.appendChild(editable);

const accessKeys = 'CEFLMOSTWs'.split('').map((letter) => body.appendChild(text(letter)));
const regularText = body.appendChild(text('Search all models'));
const mnemonic = element('MNEMONIC');
body.appendChild(mnemonic);
const mnemonicText = mnemonic.appendChild(text('Search all models'));
const keybinding = element('SPAN', { class: 'monaco-keybinding' });
body.appendChild(keybinding);
const keybindingText = keybinding.appendChild(text('Enter'));
const productNames = ['Team', 'Teams', 'Max', 'Pro'].map((name) => body.appendChild(text(name)));

// (a) 加载前已经存在的 open shadow root：遍历 body 时经 host.shadowRoot 发现。
const preHost = element('DIV');
body.appendChild(preHost);
const preRoot = preHost.attachShadow({ mode: 'open' });
const preSpan = element('SPAN');
preRoot.appendChild(preSpan);
const preText = preSpan.appendChild(text('Search all models'));

// (c) shadow host 外面的祖先命中 SKIP_SEL，跨越 shadow 边界后仍要跳过。
const skipWrap = element('DIV', { translate: 'no' });
body.appendChild(skipWrap);
const skipHost = element('DIV');
skipWrap.appendChild(skipHost);
const skipRoot = skipHost.attachShadow({ mode: 'open' });
const skipSpan = element('SPAN');
skipRoot.appendChild(skipSpan);
const skipText = skipSpan.appendChild(text('Search all models'));

function collectText(node, out = []) {
  for (const child of node.children || []) {
    if (child.nodeType === 3) out.push(child);
    else if (child.nodeType === 1) collectText(child, out);
  }
  return out;
}

let observerOptions = null;
const observedTargets = [];
const document = {
  body,
  documentElement,
  createTreeWalker(root) {
    const nodes = collectText(root);
    let index = 0;
    return { nextNode() { return nodes[index++] || null; } };
  },
  addEventListener() {},
};
const window = {
  setTimeout() { return 1; },
  setInterval() { return 1; },
  clearInterval() {},
  requestAnimationFrame(fn) { fn(); return 1; },
};
const context = {
  window,
  document,
  console: { log() {} },
  NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
  Element: FakeElement,
  MutationObserver: class {
    constructor(callback) { this.callback = callback; }
    observe(target, options) { observedTargets.push(target); observerOptions = options; }
  },
  WeakSet,
};
window.MutationObserver = context.MutationObserver;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../dist/devin-zh-dom.js'), 'utf8'), context);

// (b) 加载后才经 attachShadow 创建的根：包装器必须跟踪、观察并安排翻译。
const lateHost = element('DIV');
body.appendChild(lateHost);
const lateRoot = lateHost.attachShadow({ mode: 'open' });
const lateSpan = element('SPAN');
lateRoot.appendChild(lateSpan);
const lateText = lateSpan.appendChild(text('Search all models'));
window.__devinZhDom.rescan();

const results = [
  [input.attrs.placeholder === '搜索所有模型', '普通输入框 placeholder 已翻译'],
  [input.attrs.value === 'User text stays unchanged', '输入内容未被修改'],
  [editable.attrs.placeholder === 'Search all models', 'contenteditable 区域保持跳过'],
  [accessKeys.every((node, index) => node.nodeValue === 'CEFLMOSTWs'[index]),
    '单字母菜单访问键保持原文'],
  [regularText.nodeValue === '搜索所有模型', '普通文本仍正常翻译'],
  [mnemonicText.nodeValue === 'Search all models', 'mnemonic 节点整体跳过'],
  [keybindingText.nodeValue === 'Enter', 'Monaco 快捷键标签保持按键原文'],
  [productNames.every((node, index) => node.nodeValue === ['Team', 'Teams', 'Max', 'Pro'][index]),
    '多义产品名不被 DOM 全局词典覆盖'],
  [observerOptions && observerOptions.attributes === true
    && observerOptions.attributeFilter.includes('placeholder'), 'placeholder 属性变化已纳入观察'],
  [preText.nodeValue === '搜索所有模型', '加载前已存在的 open shadow root 文本已翻译'],
  [lateText.nodeValue === '搜索所有模型', '加载后创建的 open shadow root 文本已翻译'],
  [observedTargets.includes(lateRoot), '加载后创建的 shadow root 已纳入同一个 MutationObserver'],
  [skipText.nodeValue === 'Search all models', 'shadow host 外的 translate=no 祖先仍跳过'],
];
const gcRun = require('node:child_process').spawnSync(process.execPath, ['--expose-gc', __filename], {
  env: { ...process.env, DEVIN_ZH_GC_CHILD: '1' },
  encoding: 'utf8',
});
results.push([gcRun.status === 0, '卸载的 open shadow root 可被 GC，离屏根仍保留']);
if (gcRun.status !== 0) {
  console.log(gcRun.stdout || '');
  console.log(gcRun.stderr || '');
}
let failed = 0;
for (const [ok, label] of results) {
  console.log((ok ? '✓ ' : '✗ ') + label);
  if (!ok) failed++;
}
console.log((results.length - failed) + '/' + results.length + ' 通过');
process.exit(failed ? 1 : 0);
}
