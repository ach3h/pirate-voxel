#!/usr/bin/env python3
"""把美术交付中运行时需要的资产同步到 game/assets，便于静态部署和直接打开 index.html。"""
import json
import shutil
from pathlib import Path

root = Path(__file__).resolve().parents[2]
src = root / "assets"
dst = root / "game" / "assets"

def main():
    meta = json.loads((src / "assets.json").read_text(encoding="utf-8"))
    files = {"assets.json"}
    for ship in meta.get("ships", {}).values():
        for key in ("strip", "foam", "shadow"):
            if ship.get(key):
                files.add("ships/" + ship[key])
    sea = meta.get("sea", {})
    for key in ("day", "night", "depth"):
        if sea.get(key):
            files.add(sea[key])
    files.update(sea.get("tiles", []))
    files.update(sea.get("reefs", []))
    for group in ("fx", "ui"):
        for item in meta.get(group, {}).values():
            files.add(item["file"])
    for group in ("harpoon", "fx_extra", "ui_extra"):
        for item in meta.get(group, {}).values():
            if item.get("file"):
                files.add(item["file"])
    for item in meta.get("islands", {}).values():
        directory = item.get("dir", "islands/")
        if item.get("strip"):
            files.add(directory + item["strip"])
        if item.get("shore_foam"):
            files.add(directory + item["shore_foam"])
    for f in sorted(files):
        if not (src / f).is_file():
            print("缺少资产，使用回退：", f)
            continue
        (dst / f).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src / f, dst / f)
    dst.mkdir(parents=True, exist_ok=True)
    (dst / "manifest.js").write_text(
        "// 由 game/tools/sync_assets.py 生成；供 file:// 直接打开时使用。\n"
        + "window.PV_ASSET_MANIFEST = " + json.dumps(meta, ensure_ascii=False) + ";\n",
        encoding="utf-8",
    )
    csv_text = (root / "docs" / "balance.csv").read_text(encoding="utf-8-sig")
    data = root / "game" / "data"
    data.mkdir(parents=True, exist_ok=True)
    (data / "balance.csv").write_text(csv_text, encoding="utf-8")
    (data / "balance.js").write_text("window.PV_BALANCE_CSV = " + json.dumps(csv_text, ensure_ascii=False) + ";" + chr(10), encoding="utf-8")
    print(f"已同步 {len(files)} 项资产到 {dst}")

if __name__ == "__main__":
    main()
