'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'extension.js'), 'utf8');

function loadExtension({ platform, env = {}, appRoot, home = os.homedir(), fileSystem = fs,
  pathModule = platform === 'win32' ? path.win32 : path.posix }) {
  const commands = {};
  const messages = [];
  const executions = [];
  const vscode = {
    env: { appRoot },
    window: {
      showInformationMessage: async (message) => { messages.push(message); },
      showWarningMessage: async (message, options, ...choices) => {
        messages.push(message);
        return choices[0];
      },
    },
    commands: {
      registerCommand: (name, callback) => {
        commands[name] = callback;
        return { dispose() {} };
      },
      executeCommand: async (...args) => { executions.push(args); },
    },
  };
  // healWindowReload 需要 globalState；vm 沙盒里没有真 ExtensionContext，
  // 用一个内存 Map 提供同形接口。
  const globalState = new Map();
  const fakeContextState = {
    get: (key) => globalState.get(key),
    update: (key, value) => { globalState.set(key, value); return Promise.resolve(); },
  };
  const context = {
    module: { exports: {} },
    console: { log() {} },
    setTimeout,
    clearTimeout,
    process: { platform, env, execPath: process.execPath, pid: process.pid },
    require(name) {
      if (name === 'vscode') return vscode;
      if (name === 'fs') return fileSystem;
      if (name === 'os') return { homedir: () => home, tmpdir: os.tmpdir };
      if (name === 'path') return pathModule;
      return require(name);
    },
  };
  vm.runInNewContext(SOURCE + '\nmodule.exports.probe = { findDevinInstall, devinApp, backup, detectHostInSource, makePayload, stripAnchorTrailingComma };', context);
  return { ...context.module.exports, commands, messages, executions, globalState: fakeContextState };
}

test('macOS detects appRoot, system/user installs, and explicit bundle/Contents paths', () => {
  const cases = [
    [{ appRoot: '/custom/Devin.app/Contents/Resources/app' }, '/custom/Devin.app/Contents'],
    [{}, '/Applications/Devin.app/Contents'],
    [{}, '/home/test/Applications/Devin.app/Contents'],
    [{ env: { DEVIN_INSTALL: '/override/Devin.app/Contents' } }, '/override/Devin.app/Contents'],
    [{ env: { DEVIN_INSTALL: '/override/Devin.app' } }, '/override/Devin.app/Contents'],
  ];
  for (const [options, expected] of cases) {
    // Exact string matching also tests case-sensitive Resources resolution.
    const files = new Set([expected + '/Resources/app/product.json', expected + '/Resources/app']);
    const ext = loadExtension({
      platform: 'darwin', home: '/home/test', ...options,
      fileSystem: { existsSync: (p) => files.has(p) },
    });
    assert.equal(ext.probe.findDevinInstall(), expected);
    assert.equal(ext.probe.devinApp(expected), expected + '/Resources/app');
  }
  const missing = loadExtension({ platform: 'darwin', fileSystem: { existsSync: () => false } });
  assert.equal(missing.probe.findDevinInstall(), null);
});

test('Windows retains explicit, LOCALAPPDATA, and Program Files installation discovery', () => {
  const cases = [
    [{ DEVIN_INSTALL: 'D:\\Apps\\Devin' }, 'D:\\Apps\\Devin'],
    [{ LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' }, 'C:\\Users\\test\\AppData\\Local\\Programs\\Devin'],
    [{}, 'C:\\Program Files\\Devin'],
  ];
  for (const [env, expected] of cases) {
    const ext = loadExtension({
      platform: 'win32', env,
      fileSystem: { existsSync: (p) => p === path.win32.join(expected, 'Devin.exe') },
    });
    assert.equal(ext.probe.findDevinInstall(), expected);
    assert.equal(ext.probe.devinApp(expected), path.win32.join(expected, 'resources', 'app'));
  }
});

test('Windows detects a non-default installation from appRoot', () => {
  const expected = 'D:\\Apps\\Devin';
  const appRoot = path.win32.join(expected, 'resources', 'app');
  const fileSystem = {
    existsSync: (p) => [expected, 'E:\\Explicit\\Devin'].includes(path.win32.dirname(p))
      && path.win32.basename(p) === 'Devin.exe',
  };
  const ext = loadExtension({ platform: 'win32', appRoot, fileSystem });
  assert.equal(ext.probe.findDevinInstall(), expected);
  const explicit = loadExtension({
    platform: 'win32', appRoot, fileSystem, env: { DEVIN_INSTALL: 'E:\\Explicit\\Devin' },
  });
  assert.equal(explicit.probe.findDevinInstall(), 'E:\\Explicit\\Devin');
});

test('missing Windows installation warns how to configure DEVIN_INSTALL', () => {
  const ext = loadExtension({ platform: 'win32', fileSystem: { existsSync: () => false } });
  ext.activate({ extensionPath: ROOT, subscriptions: [], globalState: ext.globalState });
  assert.equal(ext.messages.length, 1);
  assert.ok(ext.messages[0].includes('DEVIN_INSTALL'));
});

test('re-apply with missing install reports skip, not up to date', async () => {
  const ext = loadExtension({ platform: 'win32', fileSystem: { existsSync: () => false } });
  ext.activate({ extensionPath: ROOT, subscriptions: [], globalState: ext.globalState });
  ext.messages.length = 0;
  await ext.commands['devin-zh.apply']();
  assert.ok(ext.messages.some((message) => message.includes('DEVIN_INSTALL')));
  assert.ok(!ext.messages.some((message) => message.includes('汉化已是最新')));
  assert.ok(!ext.messages.some((message) => message.includes('已重新应用汉化')));
  assert.equal(ext.messages.length, 1);
});

function write(p, value) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, typeof value === 'string' ? value : JSON.stringify(value));
}

function snapshot(root) {
  const files = {};
  if (!fs.existsSync(root)) return files;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const p = path.join(root, entry.name);
    if (entry.isDirectory()) Object.assign(files, snapshot(p));
    else files[p] = fs.readFileSync(p).toString('base64');
  }
  return files;
}

function makeFixture(t, mac) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devin-zh-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const inst = path.join(root, mac ? 'Devin.app/Contents' : 'Devin');
  const app = path.join(inst, mac ? 'Resources' : 'resources', 'app');
  const home = path.join(root, 'home');
  if (!mac) write(path.join(inst, 'Devin.exe'), '');
  const plan = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/ext-manifest.json')));
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/ext-manifest.en.json')));
  for (const [name, entries] of Object.entries(plan)) {
    const pkg = { name };
    for (const entry of entries) {
      let obj = pkg;
      for (let i = 0; i < entry.path.length - 1; i++) {
        const key = entry.path[i];
        obj = obj[key] || (obj[key] = /^\d+$/.test(String(entry.path[i + 1])) ? [] : {});
      }
      obj[entry.path[entry.path.length - 1]] = en[entry.key];
    }
    write(path.join(app, 'extensions', name, 'package.json'), pkg);
  }
  const pages = [
    ['vs/code/electron-browser/workbench/workbench.html', './workbench.js'],
    ['vs/sessions/electron-browser/sessions.html', './sessions.js'],
  ];
  const checksums = {};
  for (const [rel, anchor] of pages) {
    const file = path.join(app, 'out', rel);
    write(file, '<script src="' + anchor + '" type="module"></script>');
    checksums[rel] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('base64').replace(/=+$/, '');
  }
  write(path.join(app, 'product.json'), { version: 'test', checksums });
  const chunk = path.join(app, 'out/vs/workbench/devin-webapp-host/assets/entry-host-editor-mode-menu-test.js');
  write(chunk, 'var mu={sidebar:{a:"A"}},hu={};'
    + 'var Mt={isInitialized:false,init:function(o){this.resources=o.resources;this.isInitialized=true;return this}};'
    + 'function Eu({pseudoLocale:t=!1}={}){let n={en:{translation:t?JSON.parse(JSON.stringify(mu)):mu,review:hu}};'
    + 'return Mt.init({resources:n}),Mt}Mt.isInitialized||Eu();');
  const lp = path.join(home, 'extensions/test.language-pack-zh-hans');
  write(path.join(lp, 'package.json'), { contributes: { localizations: [{ translations: [] }] } });
  write(path.join(lp, 'translations/main.i18n.json'), { contents: { original: { key: 'original' } } });
  // A pre-existing runtime must be restored, not deleted.
  write(path.join(path.dirname(path.join(app, 'out', pages[0][0])), 'devin-zh-dom.js'), '// original runtime');
  return { inst, app, home, lp, chunk, pages };
}

const fourLayerLoads = [
  {
    name: 'via DEVIN_INSTALL',
    options(fixture, mac) {
      return {
        // On non-Windows hosts use native paths for real filesystem fixtures.
        platform: mac ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux',
        env: { DEVIN_INSTALL: fixture.inst, DEVIN_HOME: fixture.home },
        pathModule: path,
      };
    },
  },
  {
    // Discovers the install from vscode.env.appRoot only. Would miss layers 2–4
    // if findDevinInstall ignored a non-default path (the original issue).
    name: 'via appRoot (non-default path)',
    options(fixture, mac) {
      return {
        platform: mac ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux',
        env: { DEVIN_HOME: fixture.home },
        appRoot: fixture.app,
        pathModule: path,
      };
    },
  },
];

for (const layout of fourLayerLoads) {
  for (const mac of [true, false]) {
    test(`${mac ? 'macOS' : 'Windows layout'} ${layout.name}: four layers, idempotency, and complete rollback`, async (t) => {
    const fixture = makeFixture(t, mac);
    const { inst, app, home, lp, chunk, pages } = fixture;
    const before = { ...snapshot(app), ...snapshot(lp) };
    const ext = loadExtension(layout.options(fixture, mac));
    assert.equal(ext.probe.findDevinInstall(), inst);
    const activate = () => ext.activate({ extensionPath: ROOT, subscriptions: [], globalState: ext.globalState });
    activate();
    const patched = { ...snapshot(app), ...snapshot(lp) };
    assert.notDeepEqual(patched, before);
    assert.equal(fs.readFileSync(chunk, 'utf8').split('/*devin-zh*/').length, 2);
    for (const [rel] of pages) {
      const file = path.join(app, 'out', rel);
      assert.match(fs.readFileSync(file, 'utf8'), /devin-zh-dom\.js/);
      const expected = JSON.parse(fs.readFileSync(path.join(app, 'product.json'))).checksums[rel];
      const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('base64').replace(/=+$/, '');
      assert.equal(hash, expected);
    }
    assert.ok(fs.readFileSync(path.join(lp, 'translations/main.i18n.json')).equals(
      fs.readFileSync(path.join(ROOT, 'translations/main.i18n.json'))));
    const plan = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/ext-manifest.json')));
    for (const [name, fields] of Object.entries(plan)) {
      const dir = path.join(app, 'extensions', name);
      const pkg = fs.readFileSync(path.join(dir, 'package.json'), 'utf8');
      const en = JSON.parse(fs.readFileSync(path.join(dir, 'package.nls.json')));
      const zh = JSON.parse(fs.readFileSync(path.join(dir, 'package.nls.zh-cn.json')));
      for (const field of fields) {
        assert.ok(pkg.includes('%' + field.key + '%'));
        assert.equal(typeof en[field.key], 'string');
        assert.equal(typeof zh[field.key], 'string');
      }
    }
    await ext.commands['devin-zh.status']();
    assert.ok(ext.messages.some((message) => message.includes('扩展贡献点汉化 : 5 / 5')));
    const index = path.join(home, 'devin-zh-backups/files-v2/manifest.json');
    const entries = JSON.parse(fs.readFileSync(index));
    const packages = Object.keys(entries).filter((p) => p.endsWith(path.sep + 'package.json'));
    assert.equal(packages.length, 6);
    assert.equal(new Set(packages.map((p) => entries[p])).size, 6);
    assert.ok(Object.values(entries).includes(null));
    const backups = snapshot(path.dirname(index));
    activate();
    assert.deepEqual({ ...snapshot(app), ...snapshot(lp) }, patched);
    assert.deepEqual(snapshot(path.dirname(index)), backups);
    const beforeApply = ext.messages.length;
    await ext.commands['devin-zh.apply']();
    assert.ok(ext.messages.slice(beforeApply).some((message) => message.includes('汉化已是最新')));
    await ext.commands['devin-zh.uninstall']();
    assert.deepEqual({ ...snapshot(app), ...snapshot(lp) }, before);
    assert.equal(JSON.stringify(ext.executions), JSON.stringify([
      ['workbench.extensions.uninstallExtension', 'devin-zh.devin-zh-hans'],
    ]));
  });
  }
}


test('webapp host detection covers 3.11, 3.14, and the 3.17.21 decoy shape', () => {
  const ext = loadExtension({ platform: 'win32', fileSystem: { existsSync: () => false } });
  const shapes = [
    ['3.11', 'var mu={};function Eu({pseudoLocale:t=!1}={}){let n={en:{translation:t?JSON.parse(JSON.stringify(mu)):mu,review:hu}};return Mt.init({resources:n}),Mt}Mt.isInitialized||Eu()', 'mu', 'Mt.isInitialized||Eu()'],
    ['3.14', 'var mu={};function Jd({pseudoLocale:t=!1}={}){let n={en:{translation:t?JSON.parse(JSON.stringify(mu)):mu,review:hu}};return at.init({resources:n}),at}at.isInitialized||Jd()', 'mu', 'at.isInitialized||Jd()'],
    ['3.17.21', 'var nd,rd;function Kf(e){return!(e.type===`stylesheet`)}function Kf({pseudoLocale:e=!1}={}){let t={en:{translation:nd,review:rd}};return pt.init({resources:t}),pt}function WV(){pt.isInitialized||Kf()}', 'nd', 'pt.isInitialized||Kf()'],
  ];
  for (const [name, source, root, anchor] of shapes) {
    const found = ext.probe.detectHostInSource(source, name);
    assert.equal(found.root, root, name + ' root');
    assert.equal(found.anchor, anchor, name + ' anchor');
  }
  assert.equal(
    ext.probe.stripAnchorTrailingComma('function x(){pt.isInitialized||Kf(),}', 'pt.isInitialized||Kf()'),
    'function x(){pt.isInitialized||Kf()}');
});

test('3.17.21 payload merges into nd before init, preserves English keys, and is safe when unset', (t) => {
  const ext = loadExtension({ platform: 'win32', fileSystem: { existsSync: () => false } });
  const source = 'var nd,rd,id;'
    + 'var pt={isInitialized:false,use:function(){return this},init:function(o){this.resources=o.resources;this.isInitialized=true;return this}};'
    + 'function ad(){nd={sidebar:{a:"A",keep:"Keep"}};rd={};id=[]}'
    + 'function Kf(e){return!(e.type===`stylesheet`)}'
    + 'function Kf({pseudoLocale:e=!1}={}){let t={en:{translation:nd,review:rd}};return pt.use({}).init({resources:t}),pt}'
    + 'function WV(){pt.isInitialized||Kf()}';
  const found = ext.probe.detectHostInSource(source, 'chunk-entry-host-standalone-test.js');
  assert.equal(found.root, 'nd');
  assert.equal(found.anchor, 'pt.isInitialized||Kf()');

  const payload = ext.probe.makePayload({ sidebar: { a: '甲' } }, found.root);
  assert.match(payload, /^\/\*devin-zh\*\/nd&&\(Object\.assign\(nd\.sidebar/);
  const patched = source.replace(found.anchor, payload + ',' + found.anchor);
  const tmp = path.join(os.tmpdir(), 'devin-zh-317-chunk-' + process.pid + '-' + Date.now() + '.js');
  t.after(() => fs.rmSync(tmp, { force: true }));
  fs.writeFileSync(tmp, patched);
  const syntax = require('node:child_process').spawnSync(process.execPath, ['--check', tmp], { stdio: 'ignore' });
  assert.equal(syntax.status, 0);

  const context = {};
  vm.runInNewContext(patched, context);
  context.ad();
  context.WV();
  assert.equal(context.nd.sidebar.a, '甲');
  assert.equal(context.nd.sidebar.keep, 'Keep');
  assert.equal(context.pt.resources.en.translation, context.nd);

  assert.doesNotThrow(() => vm.runInNewContext('var nd;' + payload, {}));
});


test('legacy payload with swallowed anchor is replaced and the guard is restored', (t) => {
  const fixture = makeFixture(t, true);
  const anchor = 'Mt.isInitialized||Eu()';
  const base = 'var mu={sidebar:{a:"A"}},hu={};'
    + 'var Mt={isInitialized:false,init:function(o){this.resources=o.resources;this.isInitialized=true;return this}};'
    + 'function Eu({pseudoLocale:t=!1}={}){let n={en:{translation:t?JSON.parse(JSON.stringify(mu)):mu,review:hu}};'
    + 'return Mt.init({resources:n}),Mt}'
    + 'function wR(){cL=s(),' + anchor + '}';
  const legacy = '/*devin-zh*/Mt.isInitialized||Eu(),Mt.addResourceBundle("en","translation",{},true,true)/*/devin-zh*/';
  write(fixture.chunk, base.replace(anchor, legacy));

  const ext = loadExtension({
    platform: 'darwin', env: { DEVIN_INSTALL: fixture.inst, DEVIN_HOME: fixture.home },
    pathModule: path,
  });
  ext.activate({ extensionPath: ROOT, subscriptions: [], globalState: ext.globalState });

  const patched = fs.readFileSync(fixture.chunk, 'utf8');
  assert.equal(patched.split('/*devin-zh*/').length, 2);
  assert.ok(patched.includes(anchor));
  assert.ok(!patched.includes('addResourceBundle'));
  assert.ok(!patched.includes(anchor + ',}') && !patched.includes(anchor + ', }'));
  assert.ok(patched.indexOf('/*devin-zh*/') < patched.indexOf(anchor));
  const syntax = require('node:child_process').spawnSync(process.execPath, ['--check', fixture.chunk], { stdio: 'ignore' });
  assert.equal(syntax.status, 0);
});

test('backup failure throws before modifying the original target', (t) => {
  const { inst, app, home } = makeFixture(t, true);
  const original = snapshot(app);
  const ext = loadExtension({
    platform: 'darwin', env: { DEVIN_INSTALL: inst, DEVIN_HOME: home },
    pathModule: path,
    fileSystem: {
      ...fs,
      copyFileSync(source, destination) {
        if (destination.includes('files-v2')) throw new Error('simulated backup failure');
        fs.copyFileSync(source, destination);
      },
    },
  });
  const file = path.join(app, 'product.json');
  assert.throws(() => ext.probe.backup(file), /simulated backup failure/);
  assert.deepEqual(snapshot(app), original);
});

test('missing backup aborts rollback before any target is restored', async (t) => {
  const { inst, app, home } = makeFixture(t, true);
  const ext = loadExtension({
    platform: 'darwin', env: { DEVIN_INSTALL: inst, DEVIN_HOME: home },
    pathModule: path,
  });
  ext.activate({ extensionPath: ROOT, subscriptions: [], globalState: ext.globalState });
  const patched = snapshot(app);
  const index = path.join(home, 'devin-zh-backups/files-v2/manifest.json');
  const entries = JSON.parse(fs.readFileSync(index));
  const backup = Object.values(entries).filter(Boolean).pop();
  fs.unlinkSync(backup);
  await ext.commands['devin-zh.uninstall']();
  assert.deepEqual(snapshot(app), patched);
  assert.equal(ext.executions.length, 0);
  assert.ok(ext.messages.some((message) => message.includes(backup)));
});

test('legacy basename-only backups are not used for automatic rollback', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devin-zh-legacy-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(path.join(root, 'devin-zh-backups/vsix-ext/package.json'), '{}');
  const ext = loadExtension({
    platform: 'darwin', env: { DEVIN_HOME: root },
    pathModule: path, fileSystem: { ...fs, existsSync: (p) => p.startsWith(root) && fs.existsSync(p) },
  });
  ext.activate({ extensionPath: ROOT, subscriptions: [], globalState: ext.globalState });
  await ext.commands['devin-zh.uninstall']();
  assert.equal(ext.executions.length, 0);
  assert.ok(ext.messages.some((message) => message.includes('vsix-*')));
});

function checkSyntax(file) {
  return require('node:child_process').spawnSync(process.execPath, ['--check', file], { stdio: 'ignore' }).status;
}

test('runtime merge keeps the Program Files path and resets the guard scan', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools/test_runtime_merge.js'), 'utf8');
  const appBlock = src.slice(src.indexOf('const APP = (() => {'), src.indexOf('})();') + 5);
  const app = vm.runInNewContext(appBlock + '\nAPP', {
    process: { env: {} },
    path: path.win32,
    fs: { existsSync: (p) => p === 'C:\\Program Files\\Devin\\Devin.exe' },
  });
  assert.equal(app, 'C:\\Program Files\\Devin');

  const detectBlock = src.slice(src.indexOf('const GUARD_RE'), src.indexOf('let host = null'));
  const detect = vm.runInNewContext(detectBlock + '\n({ detectHost, GUARD_RE })', {});
  const long = 'function Kf({pseudoLocale:e=!1}={}){let t={en:{translation:nd,review:rd}};return pt.init({resources:t}),pt}'
    + ' '.repeat(4000) + 'pt.isInitialized||Kf()';
  const short = 'function Eu({pseudoLocale:t=!1}={}){let n={en:{translation:mu,review:hu}};return Mt.init({resources:n}),Mt}Mt.isInitialized||Eu()';
  assert.ok(long.length > short.length);
  assert.equal(detect.detectHost(long, 'long').root, 'nd');
  assert.equal(detect.detectHost(short, 'short').root, 'mu');
});

test('new payload upgrade drops the separator comma outside HOST_END', async (t) => {
  const prelude = 'var nd,rd;'
    + 'var pt={isInitialized:false,init:function(o){this.resources=o.resources;this.isInitialized=true;return this}};'
    + 'function Kf({pseudoLocale:e=!1}={}){let t={en:{translation:nd,review:rd}};return pt.init({resources:t}),pt}';
  const cases = [
    ['semicolon', 'function WV(){Xf();pt.isInitialized||Kf()}', ';,/*devin-zh*/'],
    ['return', 'function WV(){return pt.isInitialized||Kf()}', 'return ,/*devin-zh*/'],
    ['call', 'function WV(){foo(pt.isInitialized||Kf())}', '(,/*devin-zh*/'],
    ['and', 'function WV(){ready&&pt.isInitialized||Kf()}', '&&,/*devin-zh*/'],
    ['block', 'function WV(){pt.isInitialized||Kf()}', '{,/*devin-zh*/'],
    ['indent', 'function WV(){\n  pt.isInitialized||Kf()}', '\n  ,/*devin-zh*/'],
  ];
  for (const [label, callsite, bad] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devin-zh-upgrade-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const inst = path.join(root, 'Devin.app', 'Contents');
    const app = path.join(inst, 'Resources', 'app');
    const home = path.join(root, 'home');
    const extDir = path.join(root, 'ext');
    write(path.join(app, 'product.json'), { version: 'test', checksums: {} });
    const chunk = path.join(app, 'out/vs/workbench/devin-webapp-host/assets/chunk-entry-host-standalone-test.js');
    const zh = path.join(extDir, 'assets/webapp-i18n.json');
    write(chunk, prelude + callsite);
    write(zh, { sidebar: { a: '甲' } });
    const ext = loadExtension({
      platform: 'darwin',
      env: { DEVIN_INSTALL: inst, DEVIN_HOME: home },
      pathModule: path,
    });
    ext.activate({ extensionPath: extDir, subscriptions: [], globalState: ext.globalState });
    assert.equal(checkSyntax(chunk), 0, label + ' first inject');
    write(zh, { sidebar: { a: '乙' } });
    await ext.commands['devin-zh.apply']();
    const patched = fs.readFileSync(chunk, 'utf8');
    assert.equal(checkSyntax(chunk), 0, label + ' upgrade');
    assert.ok(patched.includes('"乙"'), label + ' payload was not replaced');
    assert.ok(!patched.includes('"甲"'), label + ' stale payload remained');
    assert.ok(!patched.includes(bad), label + ' leftover comma');
    assert.ok(patched.indexOf('/*devin-zh*/') < patched.indexOf('pt.isInitialized||Kf()'), label);
  }
});

function pythonBin() {
  const { spawnSync } = require('node:child_process');
  for (const bin of [process.env.PYTHON, 'python3', 'python']) {
    if (!bin) continue;
    const r = spawnSync(bin, ['-c', 'print(1)'], { encoding: 'utf8' });
    if (r.status === 0) return bin;
  }
  return null;
}

function makeOfflineInstall(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devin-zh-offline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const inst = path.join(root, 'Devin');
  write(path.join(inst, 'Devin.exe'), '');
  write(path.join(inst, 'resources/app/product.json'), { checksums: {} });
  const assets = path.join(inst, 'resources/app/out/vs/workbench/devin-webapp-host/assets');
  for (const [name, body] of Object.entries(files)) write(path.join(assets, name), body);
  const data = path.join(root, 'data');
  fs.mkdirSync(data, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'tools/data/nls-supplement.json'), path.join(data, 'nls-supplement.json'));
  return { inst, data, home: path.join(root, 'home') };
}

const HOST_317 = 'var nd,rd;'
  + 'var pt={isInitialized:false,init:function(o){this.resources=o.resources;this.isInitialized=true;return this}};'
  + 'function Kf(e){return!(e.type===`stylesheet`)}'
  + 'function Kf({pseudoLocale:e=!1}={}){let t={en:{translation:nd,review:rd}};return pt.init({resources:t}),pt}'
  + 'function WV(){Xf();/*devin-zh*/nd&&(Object.assign(nd.sidebar||(nd.sidebar={}),{"a":"甲"}))/*/devin-zh*/,pt.isInitialized||Kf()}';

test('offline extract and integrity checks follow 3.17.21 host detection', (t) => {
  const { spawnSync } = require('node:child_process');
  const py = pythonBin();
  assert.ok(py, 'python is required');

  const decoy = 'function Jd(){return 1}/*devin-zh*/at.isInitialized||Jd()/*/devin-zh*/';
  const extracted = makeOfflineInstall(t, {
    'chunk-entry-host-editor-mode-menu-decoy.js': decoy,
    'chunk-entry-host-standalone-test.js': HOST_317,
  });
  const extract = spawnSync(process.execPath, [path.join(ROOT, 'tools/extract_webapp_i18n.js')], {
    env: { ...process.env, DEVIN_INSTALL: extracted.inst, DEVIN_ZH_DATA: extracted.data },
    encoding: 'utf8',
  });
  const extractOut = (extract.stdout || '') + (extract.stderr || '');
  assert.ok(extractOut.includes('i18n chunk: chunk-entry-host-standalone-test.js'), extractOut);
  assert.ok(!extractOut.includes('未找到 i18n 入口 chunk'), extractOut);
  assert.ok(!extractOut.includes('editor-mode-menu-decoy'), extractOut);

  const legacyDir = makeOfflineInstall(t, {
    'entry-host-editor-mode-menu-old.js': 'var mu={};'
      + 'function Eu({pseudoLocale:t=!1}={}){let n={en:{translation:t?JSON.parse(JSON.stringify(mu)):mu,review:hu}};return Mt.init({resources:n}),Mt}'
      + 'Mt.isInitialized||Eu()',
  });
  const legacyExtract = spawnSync(process.execPath, [path.join(ROOT, 'tools/extract_webapp_i18n.js')], {
    env: { ...process.env, DEVIN_INSTALL: legacyDir.inst, DEVIN_ZH_DATA: legacyDir.data },
    encoding: 'utf8',
  });
  const legacyOut = (legacyExtract.stdout || '') + (legacyExtract.stderr || '');
  assert.ok(legacyOut.includes('i18n chunk: entry-host-editor-mode-menu-old.js'), legacyOut);

  const installed = makeOfflineInstall(t, {
    'chunk-entry-host-editor-mode-menu-decoy.js': decoy,
    'chunk-entry-host-standalone-test.js': HOST_317,
  });
  const report = spawnSync(py, [path.join(ROOT, 'tools/verify_integrity.py')], {
    env: {
      ...process.env,
      DEVIN_INSTALL: installed.inst,
      DEVIN_HOME: installed.home,
      DEVIN_ZH_DATA: installed.data,
    },
    encoding: 'utf8',
  });
  const reportOut = (report.stdout || '') + (report.stderr || '');
  assert.equal(report.status, 0, reportOut);
  assert.ok(reportOut.includes('webapp=injected'), reportOut);
  assert.ok(reportOut.includes('运行时查找验证通过'), reportOut);
  const written = fs.readFileSync(path.join(installed.data, 'verify-report.md'), 'utf8');
  assert.ok(written.includes('chunk-entry-host-standalone-test.js'), written);
  assert.ok(written.includes('pt.isInitialized||Kf()'), written);
  assert.ok(written.includes('中文资源合并载荷 : ✅'), written);
  assert.ok(!written.includes('❌ 未注入'), written);
  assert.ok(!written.includes('editor-mode-menu-decoy'), written);
});
