/* ============================================================
 *  colormaps.js  —  气象常用色标定义与插值
 *  每个色标由 [位置(0~1), R, G, B] 色标节点组成
 * ============================================================ */
(function (global) {
  'use strict';

  const COLORMAPS = {
    ncl: [
      [0.00, 40, 20, 110], [0.10, 30, 60, 190], [0.22, 30, 140, 220],
      [0.36, 45, 195, 170], [0.50, 120, 220, 90], [0.62, 235, 235, 60],
      [0.75, 250, 175, 40], [0.86, 240, 90, 35], [1.00, 160, 15, 25]
    ],
    turbo: [
      [0.00, 48, 18, 59], [0.10, 55, 90, 205], [0.22, 33, 168, 208],
      [0.36, 52, 210, 135], [0.50, 152, 226, 62], [0.62, 236, 200, 52],
      [0.75, 250, 132, 42], [0.86, 225, 60, 30], [1.00, 122, 4, 3]
    ],
    hot: [
      [0.00, 10, 8, 20], [0.18, 90, 12, 30], [0.36, 175, 30, 25],
      [0.55, 235, 85, 20], [0.72, 250, 155, 35], [0.86, 255, 220, 90],
      [1.00, 255, 255, 235]
    ],
    coolwarm: [
      [0.00, 30, 30, 130], [0.18, 70, 110, 205], [0.36, 150, 185, 235],
      [0.50, 245, 245, 245], [0.64, 240, 175, 145], [0.82, 195, 75, 65],
      [1.00, 120, 10, 25]
    ],
    terrain: [
      [0.00, 20, 70, 160], [0.14, 55, 135, 195], [0.28, 120, 185, 150],
      [0.42, 165, 205, 105], [0.56, 205, 200, 120], [0.70, 190, 155, 95],
      [0.84, 160, 115, 80], [1.00, 250, 250, 252]
    ],
    grayscale: [
      [0.00, 18, 18, 18], [0.25, 80, 80, 80], [0.50, 145, 145, 145],
      [0.75, 205, 205, 205], [1.00, 250, 250, 250]
    ]
  };

  const NAMES = {
    ncl: 'NCL 默认 (彩虹)', turbo: 'Turbo', hot: '热力 (Hot)',
    coolwarm: '冷暖 (Cool-Warm)', terrain: '地形 (Terrain)', grayscale: '灰度'
  };

  /** 预计算 256 级查找表，返回 Uint8ClampedArray(RGBA) */
  function buildLUT(name) {
    const stops = COLORMAPS[name] || COLORMAPS.ncl;
    const lut = new Uint8ClampedArray(256 * 4);
    let si = 0;
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      while (si < stops.length - 2 && t > stops[si + 1][0]) si++;
      const a = stops[si], b = stops[si + 1];
      const span = (b[0] - a[0]) || 1;
      const f = Math.max(0, Math.min(1, (t - a[0]) / span));
      lut[i * 4] = a[1] + (b[1] - a[1]) * f;
      lut[i * 4 + 1] = a[2] + (b[2] - a[2]) * f;
      lut[i * 4 + 2] = a[3] + (b[3] - a[3]) * f;
      lut[i * 4 + 3] = 255;
    }
    return lut;
  }

  const LUT_CACHE = {};
  function getLUT(name) {
    if (!LUT_CACHE[name]) LUT_CACHE[name] = buildLUT(name);
    return LUT_CACHE[name];
  }

  /** 取单个颜色的 CSS 字符串 */
  function colorAt(name, t) {
    const lut = getLUT(name);
    const i = Math.max(0, Math.min(255, Math.round(t * 255))) * 4;
    return `rgb(${lut[i]},${lut[i + 1]},${lut[i + 2]})`;
  }

  /** 根据变量名推荐一个色标 */
  function suggest(name) {
    const n = (name || '').toUpperCase();
    if (/^(T|TMP|T2|TSK|TMIN|TMAX|SST|TT)/.test(n)) return 'turbo';
    if (/(RAIN|PREC|PRCP| snow|SNOW|QCLOUD|QRAIN)/i.test(n)) return 'ncl';
    if (/^(U|V|W|U10|V10)/.test(n)) return 'coolwarm';
    if (/(HGT|Z|TERRAIN|XLAND|LANDMASK)/.test(n)) return 'terrain';
    return 'ncl';
  }

  global.Colormaps = { COLORMAPS, NAMES, getLUT, colorAt, suggest };
})(window);
