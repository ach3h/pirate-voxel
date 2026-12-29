import { audio } from "./audio.js";

export function createGameUI(actions) {
  const $ = (id) => document.getElementById(id);
  const touchState = { left: false, right: false, reel: false };
  let touchEnabled = window.matchMedia("(pointer: coarse)").matches || new URLSearchParams(location.search).has("touch");
  let joyId = null;
  let joySail = 0;
  const held = new Map();
  let tutorial = { step: 0, time: 0, visible: false, done: false };
  let showWaveBlockText = false;
  let tutorialWaveBlockShown = false;
  try { showWaveBlockText = localStorage.getItem("pirate-wave-block-text") === "1"; } catch {}

  const root = document.createElement("div");
  root.id = "game-ui";
  root.innerHTML = 
  '<div id="utility-bar">' +
    '<button id="btn-mute" title="静音 (M)" aria-label="切换音效">♪ 声音：开</button>' +
    '<button id="btn-help" title="操作帮助 (H)" aria-label="操作帮助">? 帮助</button>' +
    '<button id="btn-pause" title="暂停 (P / Esc)" aria-label="暂停">Ⅱ</button>' +
  '</div>' +
  '<div id="tutorial" class="hidden"><div><span id="tutorial-step"></span><p id="tutorial-text"></p></div><button id="tutorial-skip" aria-label="关闭引导">跳过</button></div>' +
  '<div id="title-screen" class="screen">' +
    '<div class="title-card">' +
      '<div class="title-kicker">BLACK SAILS · 体素海战</div>' +
      '<h1>黑帆体素海战</h1>' +
      '<p class="title-sub">乘着巨浪，穿过雷暴，击沉全部四波敌舰。</p>' +
      '<div class="title-actions"><button id="btn-start" class="primary">起航</button><button id="btn-title-help">操作引导</button></div>' +
      '<div class="title-features"><span>侧舷齐射</span><span>锁链鱼叉</span><span>浪峰掩体</span><span>雷暴夜战</span></div>' +
      '<div class="title-controls"></div>' +
      '<p class="title-tip">提示：让高大的浪峰挡在敌船与自己之间，可以吞掉来袭炮弹。</p>' +
    '</div>' +
  '</div>' +
  '<div id="help-modal" class="screen hidden"><div class="menu-card"><h2>操作指南</h2><div class="help-controls"></div>' +
    '<p class="help-note">鱼叉可以钩住敌船或岛礁。松开船与目标之间的拉力会让锁链松弛；按住收链可拖动敌船，横向航行可借力绕甩。将敌船拖向另一艘船或岛礁，撞击速度越高，伤害越大。</p>' +
    '<label class="camera-setting"><input type="checkbox" class="camera-wave-toggle"> 镜头随海浪起伏</label><div><label class="camera-setting"><input type="checkbox" class="wave-text-toggle"> 显示巨浪吞弹飘字</label></div><div class="menu-actions"><button id="btn-help-close" class="primary">返回</button><button id="btn-settings">画面设置</button><button id="btn-help-replay">重看新手引导</button></div>' +
  '</div></div>' +
  '<div id="pause-modal" class="screen hidden"><div class="menu-card pause-card"><h2>已暂停</h2><label class="camera-setting"><input type="checkbox" class="camera-wave-toggle"> 镜头随海浪起伏</label><div><label class="camera-setting"><input type="checkbox" class="wave-text-toggle"> 显示巨浪吞弹飘字</label></div><div class="menu-actions column"><button id="btn-resume" class="primary">继续航行</button><button id="btn-pause-restart">重新开始</button><button id="btn-pause-title">返回标题页</button></div></div></div>' +
  '<div id="touch-controls" class="hidden">' +
    '<div class="joy-wrap"><div id="joystick" aria-label="虚拟摇杆"><div id="joy-knob"></div></div><span>左右转向 · 上下调帆</span></div>' +
    '<div class="touch-buttons">' +
      '<button data-touch="port">左舷齐射<small>Q</small></button>' +
      '<button data-touch="stbd">右舷齐射<small>E</small></button>' +
      '<button data-touch="harpoon">鱼叉<small>自动瞄准</small></button>' +
      '<button data-touch="reel">收链<small>按住</small></button>' +
      '<button data-touch="release">松开<small>锁链</small></button>' +
      '<button data-touch="stop">停帆<small>切换航速</small></button>' +
    '</div>' +
  '</div>';
  document.body.appendChild(root);

  const helpNote = root.querySelector(".help-note");
  helpNote.textContent = "鱼叉可以钩住敌船或岛礁。距离缩短时锁链会松弛；收链可拖动敌船，横向航行可借力绕甩。将敌船拖向另一艘船或岛礁，撞击速度越高，伤害越大。";

  function renderControls() {
    const rows = touchEnabled ? [
      ["虚拟摇杆", "左右转向；向上升帆，向下收帆"],
      ["左舷 / 右舷齐射", "向对应船舷发射炮弹"],
      ["鱼叉 / 点击海面", "自动瞄准最近敌船 / 向点击处发射"],
      ["收链 / 松开", "按住收链拖船，松开结束连接"],
    ] : [
      ["W / S 或 ↑ / ↓", "升帆 / 降帆"],
      ["A / D 或 ← / →", "左转 / 右转"],
      ["Q / E", "左舷 / 右舷齐射"],
      ["鼠标左键 / Space", "向光标发射鱼叉 / 自动瞄准最近敌船"],
      ["按住 R / F 或右键", "收链 / 松开鱼叉"],
      ["M / H / P 或 Esc", "静音 / 帮助 / 暂停"],
    ];
    const html = rows.map(([k, v]) => '<div class="control-row"><kbd>' + k + '</kbd><span>' + v + '</span></div>').join("");
    root.querySelectorAll(".title-controls,.help-controls").forEach((el) => { el.innerHTML = html; });
  }

  function enableTouch() {
    if (!touchEnabled) {
      touchEnabled = true;
      actions.onTouchEnabled?.();
    }
    document.body.classList.add("touch-mode");
    syncTouch();
    renderControls();
  }
  window.addEventListener("touchstart", enableTouch, { passive: true, capture: true });
  window.addEventListener("pointerdown", () => audio.unlock(), { capture: true });
  window.addEventListener("keydown", () => audio.unlock(), { capture: true });

  audio.subscribe((muted) => {
    $("btn-mute").textContent = muted ? "♪ 声音：关" : "♪ 声音：开";
    $("btn-mute").setAttribute("aria-pressed", String(!muted));
    $("btn-mute").classList.toggle("muted", muted);
  });

  $("btn-start").addEventListener("click", actions.start);
  $("btn-title-help").addEventListener("click", () => actions.setHelp(true));
  $("btn-help").addEventListener("click", () => actions.setHelp(!actions.isHelp()));
  $("btn-help-close").addEventListener("click", () => actions.setHelp(false));
  $("btn-settings").addEventListener("click", () => {
    actions.setHelp(false);
    $("r1-hud").classList.toggle("hidden");
  });
  $("btn-help-replay").addEventListener("click", () => {
    actions.setHelp(false);
    resetTutorial();
  });

  root.querySelectorAll(".camera-wave-toggle").forEach((input) => {
    input.checked = actions.getCameraWave();
    input.addEventListener("change", () => {
      actions.setCameraWave(input.checked);
      root.querySelectorAll(".camera-wave-toggle").forEach((other) => { other.checked = input.checked; });
    });
  });
  root.querySelectorAll(".wave-text-toggle").forEach((input) => {
    input.checked = showWaveBlockText;
    input.addEventListener("change", () => {
      showWaveBlockText = input.checked;
      try { localStorage.setItem("pirate-wave-block-text", showWaveBlockText ? "1" : "0"); } catch {}
      root.querySelectorAll(".wave-text-toggle").forEach((other) => { other.checked = showWaveBlockText; });
    });
  });
  $("btn-mute").addEventListener("click", () => audio.toggle());
  $("btn-pause").addEventListener("click", actions.togglePause);
  $("btn-resume").addEventListener("click", actions.resume);
  $("btn-pause-restart").addEventListener("click", actions.start);
  $("btn-pause-title").addEventListener("click", actions.showTitle);
  $("btn-result-title")?.addEventListener("click", actions.showTitle);
  $("tutorial-skip").addEventListener("click", () => { tutorial.done = true; syncTutorial(); });

  const joy = $("joystick"), knob = $("joy-knob");
  function moveJoy(e) {
    const rect = joy.getBoundingClientRect();
    const radius = rect.width * 0.38;
    let x = (e.clientX - rect.left - rect.width / 2) / radius;
    let y = (e.clientY - rect.top - rect.height / 2) / radius;
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    knob.style.transform = 'translate(' + (x * radius) + 'px,' + (y * radius) + 'px)';
    touchState.left = x < -0.28;
    touchState.right = x > 0.28;
    const sail = y < -0.55 ? 1 : y > 0.55 ? -1 : 0;
    if (sail && sail !== joySail) actions.changeSail(sail);
    if (sail || Math.abs(y) < 0.3) joySail = sail;
  }
  function endJoy(e) {
    if (e.pointerId !== joyId) return;
    joyId = null;
    joySail = 0;
    touchState.left = touchState.right = false;
    knob.style.transform = "translate(0px,0px)";
  }
  joy.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (joyId !== null || !actions.canPlay()) return;
    joyId = e.pointerId;
    joy.setPointerCapture(e.pointerId);
    moveJoy(e);
  });
  joy.addEventListener("pointermove", (e) => { if (e.pointerId === joyId) { e.preventDefault(); moveJoy(e); } });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) joy.addEventListener(type, endJoy);

  root.querySelectorAll("[data-touch]").forEach((btn) => {
    const action = btn.dataset.touch;
    btn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      if (!actions.canPlay()) return;
      btn.setPointerCapture(e.pointerId);
      btn.classList.add("pressed");
      held.set(e.pointerId, btn);
      if (action === "reel") touchState.reel = true;
      else actions.touchAction(action);
    });
    const end = (e) => {
      if (!held.has(e.pointerId)) return;
      const b = held.get(e.pointerId);
      held.delete(e.pointerId);
      b.classList.remove("pressed");
      touchState.reel = [...held.values()].some((v) => v.dataset.touch === "reel");
    };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) btn.addEventListener(type, end);
  });
  $("touch-controls").addEventListener("contextmenu", (e) => e.preventDefault());

  function clearInput() {
    joyId = null;
    joySail = 0;
    touchState.left = touchState.right = touchState.reel = false;
    knob.style.transform = "translate(0px,0px)";
    for (const b of held.values()) b.classList.remove("pressed");
    held.clear();
  }

  function resetTutorial() {
    tutorial = { step: 0, time: 0, visible: true, done: false };
    syncTutorial();
  }

  function syncTutorial() {
    const visible = !tutorial.done && tutorial.visible && !actions.isTitle();
    $("tutorial").classList.toggle("hidden", !visible);
    if (!visible) return;
    const steps = touchEnabled ? [
      "推动左侧摇杆转向，向上推动可升帆加速。",
      "让敌船位于船的侧面，点击对应的左舷或右舷齐射。",
      "点击「鱼叉」钩住敌船，按住「收链」拖动它撞向其他船只或岛礁。",
    ] : [
      "按 W 升帆加速，用 A / D 转向。船只转向和停止都有惯性。",
      "让敌船位于船的侧面，按 Q 左舷齐射或 E 右舷齐射。",
      "按 Space 或点击敌船发射鱼叉，按住 R 收链拖船，按 F 松开。",
    ];
    $("tutorial-step").textContent = "航行引导 " + (tutorial.step + 1) + "/3";
    $("tutorial-text").textContent = steps[tutorial.step];
  }

  function syncTouch() {
    const show = touchEnabled && !actions.isTitle() && actions.isPlay();
    $("touch-controls").classList.toggle("hidden", !show);
    document.body.classList.toggle("touch-mode", touchEnabled);
    document.body.classList.toggle("touch-playing", show);
  }

  function update(dt, input, data) {
    const shootingData = data || {};
    if (!tutorial.done && tutorial.visible && !actions.isTitle()) {
      tutorial.time += dt;
      let advance = false;
      if (tutorial.step === 0) {
        if (input.left || input.right) tutorial.steered = (tutorial.steered || 0) + dt;
        advance = (tutorial.steered || 0) > 0.5 && tutorial.time > 2;
      } else if (tutorial.step === 1) advance = shootingData.fired > 0 && tutorial.time > 1.2;
      else if (tutorial.step === 2) advance = shootingData.hooked || tutorial.time > 18;
      if (advance || tutorial.time > 20) {
        tutorial.step++;
        tutorial.time = 0;
        if (tutorial.step >= 3) tutorial.done = true;
        syncTutorial();
      }
    }

    root.querySelectorAll("[data-touch]").forEach((btn) => {
      const a = btn.dataset.touch;
      let disabled = false;
      if (a === "port") disabled = shootingData.portCd > 0;
      if (a === "stbd") disabled = shootingData.stbdCd > 0;
      if (a === "harpoon") disabled = shootingData.harpoon !== "ready";
      if (a === "reel" || a === "release") disabled = shootingData.harpoon !== "hooked" && !(a === "release" && shootingData.harpoon === "flying");
      if (btn.dataset.disabled !== String(disabled)) {
        btn.dataset.disabled = String(disabled);
        btn.classList.toggle("unavailable", disabled);
      }
    });
  }

  function refresh(state) {
    $("title-screen").classList.toggle("hidden", !state.title);
    $("help-modal").classList.toggle("hidden", !state.help);
    $("pause-modal").classList.toggle("hidden", !state.paused);
    document.body.classList.toggle("on-title", state.title);
    $("btn-pause").classList.toggle("hidden", state.title);
    syncTouch();
    syncTutorial();
  }

  renderControls();
  if (touchEnabled) enableTouch();

  return {
    touchState, clearInput, resetTutorial, update, refresh, enableTouch,
    get touchEnabled() { return touchEnabled; },
    get tutorial() { return tutorial; },
    consumeWaveBlockText() {
      if (showWaveBlockText) return true;
      if (tutorial.visible && !tutorial.done && !actions.isTitle() && !tutorialWaveBlockShown) {
        tutorialWaveBlockShown = true;
        return true;
      }
      return false;
    },
  };
}
