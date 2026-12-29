(function (global) {
  'use strict';

  const PV = (global.PV = global.PV || {});

  PV.WORLD = {
    width: 3200,
    height: 3200,
    pixelScale: 2,        // Internal low-res pixel buffer divisor (crisp voxel pixel look)
    seaBufferScale: 4,    // Ocean wave field pixel resolution divisor
  };

  PV.WEATHERS = {
    sunny: {
      id: 'sunny',
      label: '☀ 晴朗',
      waveAmp: 1.0,
      swellAmp: 18.0,
      waveSpeed: 1.0,
      crestThreshold: 11.5,
      blockThreshold: 7.5,
      deepColor: [14, 92, 148],
      midColor: [20, 142, 178],
      shallowColor: [58, 198, 192],
      sandColor: [152, 206, 178],
      foamColor: [238, 250, 255],
      ambientDark: 0.0,
      rainCount: 0,
      lightning: false,
      lanternGlow: 0.0,
    },
    rain: {
      id: 'rain',
      label: '🌧 雨夜',
      waveAmp: 1.35,
      swellAmp: 24.0,
      waveSpeed: 1.22,
      crestThreshold: 13.5,
      blockThreshold: 8.5,
      deepColor: [10, 24, 44],
      midColor: [16, 40, 66],
      shallowColor: [26, 66, 86],
      sandColor: [44, 78, 86],
      foamColor: [182, 212, 232],
      ambientDark: 0.34,
      rainCount: 150,
      lightning: false,
      lanternGlow: 0.85,
    },
    storm: {
      id: 'storm',
      label: '⛈ 雷暴',
      waveAmp: 1.75,
      swellAmp: 31.0,
      waveSpeed: 1.48,
      crestThreshold: 15.5,
      blockThreshold: 9.5,
      deepColor: [7, 16, 32],
      midColor: [12, 30, 52],
      shallowColor: [20, 52, 72],
      sandColor: [34, 62, 72],
      foamColor: [198, 226, 246],
      ambientDark: 0.44,
      rainCount: 240,
      lightning: true,
      lanternGlow: 1.0,
    },
  };

  PV.WEATHER_ORDER = ['sunny', 'rain', 'storm'];

  PV.SHIP_TYPES = {
    player: {
      name: '黑帆护卫舰',
      maxHp: 120,
      hpSegments: 8,
      radius: 22,
      mass: 2.2,
      maxThrust: 235,
      reverseThrust: 85,
      turnRate: 1.85,
      forwardDrag: 0.72,
      lateralDrag: 2.65,
      cannonsPerSide: 6,
      cannonCooldown: 2.3,
      cannonSpeed: 295,
      cannonVz: 76,
      cannonDamage: 15,
      spriteKey: 'player_frigate',
      scale: 2.1,
    },
    sloop: {
      name: '巡逻单桅帆船',
      maxHp: 55,
      radius: 16,
      mass: 1.05,
      maxThrust: 185,
      reverseThrust: 60,
      turnRate: 2.1,
      forwardDrag: 0.82,
      lateralDrag: 2.8,
      cannonsPerSide: 3,
      cannonCooldown: 3.3,
      cannonSpeed: 245,
      cannonVz: 70,
      cannonDamage: 9,
      spriteKey: 'enemy_sloop',
      scale: 1.85,
    },
    frigate: {
      name: '皇家三桅战舰',
      maxHp: 105,
      radius: 21,
      mass: 1.9,
      maxThrust: 165,
      reverseThrust: 55,
      turnRate: 1.4,
      forwardDrag: 0.78,
      lateralDrag: 2.6,
      cannonsPerSide: 5,
      cannonCooldown: 3.6,
      cannonSpeed: 260,
      cannonVz: 74,
      cannonDamage: 11,
      spriteKey: 'enemy_frigate',
      scale: 2.05,
    },
  };

  PV.HARPOON = {
    maxRange: 340,
    projectileSpeed: 760,
    segments: 16,
    minLength: 75,
    reelSpeed: 135,
    stiffness: 0.85,
    pullForce: 460,
    slamSpeedThreshold: 115,
    slamDamageMultiplier: 0.42,
  };

  PV.GRAVITY = 155;
})(window);
