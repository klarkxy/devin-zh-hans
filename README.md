# Devin 简体中文

为 **Devin Desktop**（基于 VS Code / Windsurf 的桌面客户端）提供完整简体中文界面。

**[⬇ 下载最新版 devin-zh-hans.vsix](https://github.com/klarkxy/devin-zh-hans/releases/latest/download/devin-zh-hans.vsix)**
　·　[全部版本](https://github.com/klarkxy/devin-zh-hans/releases)　·　[更新日志](CHANGELOG.md)

## 核心特性

- **四层完整覆盖**：同时汉化 VS Code 外壳语言包（`main.i18n.json`）、5 个内置扩展贡献点（`package.nls.zh-cn.json`）、Agent UI 的 i18next 资源，以及动态渲染的 DOM 文本。
- **自动自愈与幂等**：每次启动静默检测并补全因 Devin 更新被覆盖的汉化层，同步更新 `product.json` 校验和，避免“安装似乎损坏”提示。
- **不侵入代码与对话**：刻意跳过代码编辑器（Monaco）、终端（xterm）、Agent 消息正文及输入框内容。
- **完整备份与回滚**：修改前按完整路径备份至 `~/.devin/devin-zh-backups/files-v2/`，支持一键回滚。

## 快速开始

### Windows

```powershell
# 1. 关闭 Devin
Get-Process Devin -ErrorAction SilentlyContinue | Stop-Process -Force

# 2. 安装 VSIX
& "$env:LOCALAPPDATA\Programs\Devin\bin\devin-desktop.cmd" --install-extension .\devin-zh-hans.vsix

# 3. 启动 Devin（不要携带 ELECTRON_RUN_AS_NODE）
Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Start-Process "$env:LOCALAPPDATA\Programs\Devin\Devin.exe"
```

若安装在非默认目录且无法自动识别，请将用户环境变量 `DEVIN_INSTALL` 设为包含 `Devin.exe` 的目录后重启。

### macOS

> **注意**：安装前请先完整备份 `Devin.app` 并确保当前用户可写应用目录。修改 `.app` 内资源会使原有 macOS 代码签名失效，本插件不执行重签名；如系统阻止启动，请恢复原 `.app` 备份。

```sh
"/Applications/Devin.app/Contents/Resources/app/bin/devin-desktop" \
  --install-extension ./devin-zh-hans.vsix
open -a Devin
```

> 首次安装后请**重启一次 Devin** 使其完全生效；若外壳仍为英文，在命令面板执行 `Configure Display Language` 并选择简体中文。

## 基本用法

在命令面板（`Ctrl+Shift+P` / `Cmd+Shift+P`）中使用以下命令：

| 命令 | 说明 |
|---|---|
| `Devin 中文: 查看汉化状态` | 查看四层落地与 `product.json` 校验和自洽状态 |
| `Devin 中文: 重新应用汉化` | 手动重新落地所有汉化（幂等，Devin 更新后可用） |
| `Devin 中文: 卸载汉化并回滚` | 按备份清单还原修改文件、清理新建文件并卸载扩展 |

仅卸载扩展（不还原已修改资源）：

```powershell
& "$env:LOCALAPPDATA\Programs\Devin\bin\devin-desktop.cmd" --uninstall-extension devin-zh.devin-zh-hans
```

## 开发与测试

```sh
# 跨平台回归测试（无需本机安装 Devin）
node --test tools/test_installation.js
node tools/test_dom_runtime.js
node --test tools/test_i18n_overrides.js
python tools/test_webapp_overrides.py
python tools/check_translations.py

# 构建产物与 VSIX 打包
python tools/build_patch.py
python tools/build_dom.py
python tools/build_vsix.py
```

维护流水线与升级要点见 [`tools/README.md`](tools/README.md)。

## License

[MIT](LICENSE)（语言包内含 Microsoft 官方 zh-hans 译文，采用 MIT 许可）。
