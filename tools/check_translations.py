#!/usr/bin/env python3
"""校验 tools/data/zh/ 下全部译文 JSON 的编码、结构与占位符一致性。"""

import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
ZH_DIR = ROOT / "tools" / "data" / "zh"

RE_MUSTACHE = re.compile(r"\{\{[^{}]+\}\}")
RE_CMD_LINK = re.compile(r"\[\[[^\]]+\]\]")
RE_POS_ARG = re.compile(r"\{\d+\}")
NESTED_FILES = {"context-overrides.json", "webapp-key-overrides.json", "g8-brand.json"}


def check_file(path: pathlib.Path) -> list[str]:
    errs: list[str] = []
    rel = path.relative_to(ROOT)
    raw = path.read_bytes()
    if raw.startswith(b"\xef\xbb\xbf"):
        errs.append(f"{rel}: 含 UTF-8 BOM")
    try:
        data = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        return errs + [f"{rel}: JSON 解析失败: {exc}"]

    if not isinstance(data, dict):
        return errs + [f"{rel}: 顶层必须是 JSON 对象"]

    if path.name in NESTED_FILES:
        return errs

    is_webapp = "webapp" in path.parts
    for k, v in data.items():
        if not isinstance(k, str) or not isinstance(v, str):
            errs.append(f"{rel}: 非字符串键值: {k!r}")
            continue
        if is_webapp:
            for tok in RE_MUSTACHE.findall(k):
                if tok not in v:
                    errs.append(f"{rel}: 缺失插值 {tok} -> {k[:60]!r}")
            for tok in RE_CMD_LINK.findall(k):
                if tok not in v:
                    errs.append(f"{rel}: 缺失链接标记 {tok} -> {k[:60]!r}")
        else:
            for tok in RE_POS_ARG.findall(k):
                if tok not in v:
                    errs.append(f"{rel}: 缺失位置参数 {tok} -> {k[:60]!r}")
    return errs


def main() -> int:
    files = sorted(ZH_DIR.rglob("*.json"))
    if not files:
        print("FAIL: 未找到 tools/data/zh/**/*.json")
        return 1
    all_errs: list[str] = []
    for f in files:
        all_errs.extend(check_file(f))
    if all_errs:
        print(f"FAIL: 共发现 {len(all_errs)} 处译文规范错误（展示前 20 条）:")
        for e in all_errs[:20]:
            print("  -", e)
        return 1
    print(f"OK: 已校验 {len(files)} 个译文 JSON 文件，无编码/结构/占位符错误")
    return 0


if __name__ == "__main__":
    sys.exit(main())
