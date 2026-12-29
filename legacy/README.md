# 黑帆体素海战 · Pirate Voxel

轻量级 HTML5 Canvas **Sprite-Stacking（体素切片堆叠）** 海盗海战游戏，参考 X 平台 @Kfowever 的体素像素风海战 Demo。纯原生 HTML / CSS / JavaScript，无需构建。

- **GitHub Pages**：https://ach3h.github.io/pirate-voxel/
- **备用试玩地址**：https://achlab.top/pirate/

当前版本：**0.3.0**。

## 玩法

一局共 4 波：前两波为晴天，第三波为雨夜，第四波为雷暴。击败全部敌船即可获胜。玩家每侧有 7 门炮；海浪会挡住低飞的炮弹，瞄准线变成蓝白色虚线时，表示这一侧预计会被浪挡住。鱼叉可钩住敌船或岛屿，用来绕甩或拖拽撞击。

渲染海面和判定炮弹使用同一波高场；挡弹只计算涌浪分量，并乘以各天气的 blockScale，显示浪高不变。接近海域边缘时会受到推回力，并显示“即将离开海域”。

## 操作说明

| 按键 / 操作 | 功能 |
|---|---|
| `W / S` 或 `↑ / ↓` | 升 / 降一档风帆：倒帆、收帆、半帆、满帆 |
| `A / D` 或 `← / →` | 左转 / 右转 |
| `Q / E` | 左舷 / 右舷齐射 |
| 鼠标左键 / `Space` | 发射锁链鱼叉；已发射时再次按下则松开 |
| 按住 `R` / `Shift+R`，或滚轮 | 收链 / 放链 |
| 鼠标右键 / `F` | 松开鱼叉 |
| `Tab` | 切换火炮 / 鱼叉瞄准提示（两种武器始终都能直接使用） |
| `T` | 手动切换天气 |
| `M / H / Esc` | 静音 / 帮助 / 暂停 |
| `F3` | 调试信息 |

帮助面板可进入训练模式，也可以用 `?training=1` 打开。

## 目录结构

- `js/config.js`、`js/balance.js`、`data/`：集中配置和数值表。
- `js/waves.js`：共享波高场。
- `js/entities.js`、`js/harpoon.js`、`js/gameplay.js`：航行、炮击、敌船 AI、鱼叉和战斗流程。
- `js/assets.js`、`js/sprites.js`、`js/render.js`：美术资产、程序绘制回退和渲染。
- `js/main.js`、`js/audio.js`：启动、输入和音效。
- `assets/`：运行时美术资产，包括船只、岛屿、锁链、特效和 HUD；缺少资产时回退到程序绘制。

精灵每层向上偏移由 `PV.RENDER.layerStep` 控制，默认 1.0 逻辑像素。

在共享项目目录中运行 `python3 /workspace/pirate-voxel/game/tools/sync_assets.py`，可从上级 `assets/` 和 `docs/balance.csv` 同步资产与数值，并生成支持 `file://` 打开的脚本副本。

## 本地运行与部署

- 直接打开 `index.html`，或运行 `python3 -m http.server 8000` 访问 `http://127.0.0.1:8000/`。
- GitHub Pages：将本目录推送到 `ach3h/pirate-voxel` 的 `main` 分支根目录。
- 项目目录中的 `/workspace/pirate-voxel/verify.py` 用于浏览器验证和更新截图。
