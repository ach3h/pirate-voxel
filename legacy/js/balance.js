(function (global) {
  'use strict';
  const PV = global.PV;

  PV.VERSION = '0.3.0';
  PV.BOUNDARY = { playerDistance: 160, forceMultiplier: 1.2, enemyDistance: 200, hardMargin: 60 };
  Object.assign(PV.WORLD, {
    pixelScale: 2,
    seaBufferScale: 4,
    logicalWidth: 480,
    logicalHeight: 360,
  });
  PV.RENDER = {
    logicalWidth: 480,
    logicalHeight: 360,
    displayScale: 2,
    // 每层向上偏移的逻辑像素数；默认与美术规范一致。
    layerStep: 1.0,
  };
  PV.SAILS = {
    '-1': { name: '倒帆', ratio: -0.25 },
    '0': { name: '收帆', ratio: 0 },
    '1': { name: '半帆', ratio: 0.55 },
    '2': { name: '满帆', ratio: 1 },
  };
  PV.WIND = { tail: 1, side: 1.1, head: 0.65 };
  PV.CANNON = {
    muzzleHeight: 6, radius: 2, safeDist: 28, spreadDeg: 4,
    fanDeg: 2, interval: 0.04, maxFlight: 3.5, substeps: 3,
    blockMargin: 0, hitHeight: 22, speedVariation: 0.05,
  };
  PV.COLLISION = {
    threshold: 60, k: 3.2, divisor: 1000, draggedMultiplier: 1.5,
    playerMultiplier: 0.5, cooldown: 0.6, restitution: 0.2, hitstop: 0.05,
  };
  PV.WAVE_RULES = {
    delay: 5, heal: 0.15, spawnOffset: 200, maxAttackers: 2,
    sinkTime: 3, playerInvulnerability: 0.3,
  };
  PV.WEATHER_RULES = {
    transition: 2, lightningMin: 6, lightningMax: 12,
    rainSpeed: 900, rainAngle: 15 * Math.PI / 180,
  };
  PV.CAMERA = { smoothing: 4, lookahead: 0.35 };
  PV.FIXED_DT = 1 / 60;
  PV.WAVE_CONFIG = { wavelength: 460, crossWavelength: 620 };
  PV.ENCOUNTERS = [];

  const shipDefs = {
    '玩家船': { key: 'player', name: '黑帆护卫舰', spriteKey: 'player_frigate', length: 92, beam: 34, kTurn: 5, patrol: 0, patrolTime: [5, 6], fireArc: 25, reaction: 0, flee: 0 },
    '单桅快船': { key: 'sloop', name: '单桅快船', spriteKey: 'enemy_sloop', length: 56, beam: 22, kTurn: 6, patrol: 350, patrolTime: [4, 6], fireArc: 25, reaction: 0.4, flee: 0.2, engage: 160 },
    '双桅船': { key: 'brig', name: '双桅船', spriteKey: 'enemy_brig', length: 76, beam: 28, kTurn: 4.5, patrol: 280, patrolTime: [5, 7], fireArc: 25, reaction: 0.6, flee: 0.2, engage: 180 },
    '三桅战舰': { key: 'warship', name: '三桅战舰', spriteKey: 'enemy_warship', length: 112, beam: 40, kTurn: 3.5, patrol: 220, patrolTime: [6, 8], fireArc: 20, reaction: 0.8, flee: 0, engage: 200 },
  };
  const shipFields = {
    '血量HP': 'maxHp', '质量': 'mass', '碰撞半径': 'radius',
    '满帆最高速': 'maxSpeed', '半帆目标速度': 'halfSpeed',
    '加速趋近系数k_acc': 'kAcc', '减速趋近系数k_dec': 'kDec',
    '横向阻力k_lat': 'lateralDrag', '最大转向角速度': 'turnRate',
    '每舷炮数': 'cannonsPerSide', '装填时间': 'cannonCooldown',
    '单发伤害': 'cannonDamage', '炮口水平速度': 'cannonSpeed',
    '炮口竖直初速': 'cannonVz', '射程': 'range', 'AI命中率系数': 'accuracy',
  };
  const weatherFields = {
    '碎浪振幅倍率waveAmp': 'waveAmp', '主涌浪振幅swellAmp': 'swellAmp',
    '波速倍率waveSpeed': 'waveSpeed', '浪峰泡沫阈值crestThreshold': 'crestThreshold',
    '环境压暗ambientDark': 'ambientDark', '操控系数': 'control',
    'AI侦测半径': 'detection', '雨粒子数': 'rainCount', '船灯强度': 'lanternGlow',
  };
  const generic = {
    '炮弹': {
      '重力g': [PV, 'GRAVITY'], '炮口高度z0': [PV.CANNON, 'muzzleHeight'],
      '炮弹半径': [PV.CANNON, 'radius'], '出膛保护距离': [PV.CANNON, 'safeDist'],
      '角度散布': [PV.CANNON, 'spreadDeg'], '相邻炮点火间隔': [PV.CANNON, 'interval'],
      '最大飞行时间': [PV.CANNON, 'maxFlight'],
    },
    '波浪': {
      
      '交叉涌浪波长': [PV.WAVE_CONFIG, 'crossWavelength'],
    },
    '风向': {
      '顺风效率': [PV.WIND, 'tail'], '侧风效率': [PV.WIND, 'side'], '逆风效率': [PV.WIND, 'head'],
    },
    '鱼叉': {
      '射程': [PV.HARPOON, 'maxRange'], '飞行速度': [PV.HARPOON, 'projectileSpeed'],
      '冷却_命中后松开': [PV.HARPOON, 'cooldownHit'], '冷却_未命中': [PV.HARPOON, 'cooldownMiss'],
      '最小绳长': [PV.HARPOON, 'minLength'], '最大绳长': [PV.HARPOON, 'maxLength'],
      '收链速度': [PV.HARPOON, 'reelSpeed'], '约束刚度': [PV.HARPOON, 'stiffness'],
      '张力归一化距离': [PV.HARPOON, 'tensionDist'], 'Verlet段数': [PV.HARPOON, 'segments'],
      'Verlet阻尼': [PV.HARPOON, 'damping'], '绕甩助力': [PV.HARPOON, 'swingAccel'],
      '收链切向助力': [PV.HARPOON, 'reelSwingAccel'], '绕甩速度上限倍率': [PV.HARPOON, 'swingCap'],
    },
    '撞击': {
      '速度阈值': [PV.COLLISION, 'threshold'], '伤害系数K': [PV.COLLISION, 'k'],
      '能量归一化除数': [PV.COLLISION, 'divisor'], '被拖拽船撞击倍率': [PV.COLLISION, 'draggedMultiplier'],
      '玩家受撞击倍率': [PV.COLLISION, 'playerMultiplier'], '同一对撞击冷却': [PV.COLLISION, 'cooldown'],
      '碰撞弹性': [PV.COLLISION, 'restitution'],
    },
    '波次': {
      '波次间隔': [PV.WAVE_RULES, 'delay'], '波次间回复比例': [PV.WAVE_RULES, 'heal'],
    },
  };
  Object.assign(PV.HARPOON, {
    damping: 0.96, tensionDist: 45, cooldownHit: 2.5, cooldownMiss: 1.5,
    maxLength: 340, swingAccel: 60, reelSwingAccel: 40, swingCap: 1.35,
    iterations: 5, slackFactor: 0.12, breakStretch: 1.6, breakTime: 1.5,
  });

  function parseCSV(text) {
    const rows = [];
    let row = [], cell = '', quoted = false;
    text = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    if (cell.length || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  PV.Balance = {
    source: '',
    rows: 0,
    apply(text, source) {
      const rows = parseCSV(text).slice(1);
      const ships = {};
      for (const [label, d] of Object.entries(shipDefs)) {
        ships[label] = { ...d, hpSegments: 3, scale: 2, accuracy: 1 };
      }
      const encounters = [];
      let count = 0;
      for (const row of rows) {
        if (row.length < 4 || !row[0]) continue;
        const [cat, obj, param, val] = row.map((s) => s.trim());
        const n = Number(val);
        count++;
        if (cat === '船只' && ships[obj] && shipFields[param]) {
          ships[obj][shipFields[param]] = n;
        } else if (cat === '边界' && obj === '通用') {
          const key = { '玩家软推回距离': 'playerDistance', '推回力倍率': 'forceMultiplier', '敌船掉头距离': 'enemyDistance' }[param];
          if (key) PV.BOUNDARY[key] = n;
        } else if (cat === '波浪' && obj === '按天气' &&
                   ['主涌浪波长', '主涌浪速度', '挡弹系数blockScale'].includes(param)) {
          if (!PV.OCEAN) PV.OCEAN = { wavelengths: {}, speeds: {}, blockScale: {} };
          const target = param === '主涌浪波长' ? PV.OCEAN.wavelengths :
            param === '主涌浪速度' ? PV.OCEAN.speeds : PV.OCEAN.blockScale;
          PV.WEATHER_ORDER.forEach((id, i) => { target[id] = Number(row[3 + i]); });
        } else if (weatherFields[param] && obj === '按天气') {
          PV.WEATHER_ORDER.forEach((id, i) => { PV.WEATHERS[id][weatherFields[param]] = Number(row[3 + i]); });
        } else if (generic[cat] && generic[cat][param]) {
          const [target, key] = generic[cat][param];
          target[key] = n;
        } else if (cat === '波次' && /^第\d+波$/.test(obj)) {
          const counts = val.split('/').map(Number);
          const note = (row[6] || '') + ' ' + (row[5] || '');
          const index = ['第1波', '第2波', '第3波', '第4波'].indexOf(obj);
          const weather = note.includes('雷暴') ? 'storm' : note.includes('雨夜') ? 'rain' : note.includes('晴') ? 'sunny' :
            (index >= 3 ? 'storm' : index === 2 ? 'rain' : 'sunny');
          const list = [];
          ['sloop', 'brig', 'warship'].forEach((type, i) => {
            for (let j = 0; j < counts[i]; j++) list.push(type);
          });
          encounters.push({ weather, ships: list });
        }
      }
      const result = {};
      for (const s of Object.values(ships)) {
        s.halfRatio = s.halfSpeed / s.maxSpeed;
        result[s.key] = s;
      }
      for (const [label, s] of Object.entries(ships)) {
        for (const field of Object.values(shipFields)) {
          if (field !== 'accuracy' && !Number.isFinite(s[field])) {
            throw new Error('balance.csv 缺少数值：' + label + ' / ' + field);
          }
        }
      }
      if (!encounters.length) throw new Error('balance.csv 缺少波次配置');
      PV.SHIP_TYPES = result;
      PV.ENCOUNTERS = encounters;
      const extra = {
        sunny: { visibility: 1, median: 3.2 },
        rain: { visibility: 0.8, median: 4.2 },
        storm: { visibility: 0.65, median: 5.5 },
      };
      for (const id of PV.WEATHER_ORDER) Object.assign(PV.WEATHERS[id], extra[id]);
      this.source = source;
      this.rows = count;
    },
    async load() {
      if (global.location.protocol !== 'file:') {
        try {
          const r = await fetch('data/balance.csv', { cache: 'no-cache' });
          if (r.ok) {
            this.apply(await r.text(), 'data/balance.csv');
            return;
          }
        } catch (e) {
          console.warn('读取 balance.csv 失败，使用本地副本。', e);
        }
      }
      if (global.PV_BALANCE_CSV) this.apply(global.PV_BALANCE_CSV, 'data/balance.js');
    },
  };
  if (global.PV_BALANCE_CSV) PV.Balance.apply(global.PV_BALANCE_CSV, 'data/balance.js');
})(window);
