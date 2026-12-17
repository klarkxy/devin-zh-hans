# tools 维护说明

本目录存放分析、构建、校验与发布脚本。路径解析统一通过 `tools/_paths.py`，尊重环境变量 `DEVIN_INSTALL`（Devin 安装目录或 `.app`）、`DEVIN_HOME`（默认 `~/.devin`）与 `DEVIN_PLUGIN_REPO`。

## 固定构建顺序

```sh
python tools/analyze_nls.py          # 1. 分析 NLS 缺口
python tools/analyze_webapp.py       # 2. 分析 Agent UI i18n 缺口
python tools/build_manifest_plan.py  # 3. 生成内置扩展贡献点计划
python tools/build_patch.py          # 4. 生成 translations/ 与 assets/
python tools/build_dom.py            # 5. 生成 dist/devin-zh-dom.js
python tools/check_translations.py   # 6. 校验全部译文 JSON 编码与占位符
python tools/build_vsix.py           # 7. 打包输出至 build/
```

## 关键维护准则

- **改词典后必须重跑 `build_dom.py`**：`dist/devin-zh-dom.js` 随 VSIX 分发且必须提交；`extension.js` 只复制该文件，不现场生成。
- **不要伪造 `languagepacks.json` 哈希**：第 2 层通过 `package.nls.zh-cn.json` 生效，无需改写 `languagepacks.json`。
- **Devin 升级导致第 3 层锚点变化时**：运行时会在 `entry-host-*` / `chunk-entry-host-*` chunk 中自动探测初始化守卫、初始化函数与资源根；若探测失败，先按新产物修正 `detectHostInSource` 的守卫/资源根正则，并用 `node tools/verify_layers.js --apply` 沙盒验证幂等性。
- **发版一致性**：打 `v<version>` tag 前同步更新 `package.json` 的 `version` 与 `CHANGELOG.md`，CI 会强校验 tag 与版本一致。
