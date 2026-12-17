/* ============================================================
 *  app.js  —  WRF 可视化平台主逻辑与渲染引擎
 * ============================================================ */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const canvas = $('mapCanvas');
  const ctx = canvas.getContext('2d');
  const cbarCanvas = $('colorbarCanvas');
  const cbarCtx = cbarCanvas.getContext('2d');

  const S = {
    data: null,
    varName: null,
    timeIdx: 0,
    levelIdx: 0,
    cmap: 'ncl',
    autoRange: true,
    min: 0, max: 1,
    smooth: true,
    contour: false,
    wind: false,
    grid: true,
    zoom: 1,
    panX: 0, panY: 0,
    playing: false,
    timer: null,
    slice: null,
    offscreen: null,
    has3D: false,
    drag: null,
    geo: null
  };
  window.__WRF = S; // 调试钩子，便于自动化测试与状态检查

  /* ---------------- 工具 ---------------- */
  function fmt(v, digits) {
    if (!Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (digits != null) return v.toFixed(digits);
    if (a === 0) return '0';
    if (a >= 1e5 || a < 1e-3) return v.toExponential(2);
    if (a >= 100) return v.toFixed(1);
    if (a >= 1) return v.toFixed(2);
    return v.toFixed(3);
  }
  let toastTimer;
  function toast(msg, err) {
    const el = $('toast');
    el.textContent = msg; el.hidden = false;
    el.classList.toggle('err', !!err);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
  }

  /* ---------------- 数据绑定 ---------------- */
  function useData(data) {
    S.data = data;
    S.timeIdx = 0; S.levelIdx = 0;
    S.zoom = 1; S.panX = 0; S.panY = 0;
    S.geo = computeGeo();
    const meta = $('fileMeta');
    meta.innerHTML = data.summary().map(([k, v]) =>
      `<div class="k">${k}</div><div class="v">${escapeHTML(v)}</div>`).join('');
    meta.hidden = false;
    $('fileInfo').hidden = true;
    $('dataBadge').textContent = data.kind === 'demo' ? '演示数据' : '文件已载入';
    $('dataBadge').className = 'badge badge-ok';
    $('emptyHint').hidden = false;

    $('timeSlider').max = Math.max(0, data.times.length - 1);
    $('timeSlider').value = 0;
    $('timeSlider').disabled = data.times.length <= 1;
    $('timeLabel').textContent = data.times[0] || '—';

    renderVarList();
    const vars = data.displayVars;
    if (vars.length) {
      const preferred = ['T2', 'T', 'RAINNC', 'TMP', vars[0]].find(n => vars.includes(n));
      selectVar(preferred);
      toast(`${data.kind === 'demo' ? '演示数据' : '文件'}载入成功：${vars.length} 个变量，${data.times.length} 个时间步`);
    } else {
      toast('文件中未找到可展示的变量', true);
    }
  }

  function escapeHTML(s) {
    return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function renderVarList(filter) {
    const list = $('varList');
    const data = S.data;
    if (!data) { list.innerHTML = '<div class="list-empty">载入数据后显示变量</div>'; return; }
    const q = (filter || '').trim().toLowerCase();
    const names = data.displayVars.filter(n => {
      const v = data.vars[n];
      return !q || n.toLowerCase().includes(q) || (v.attrs?.description || '').toLowerCase().includes(q)
        || (v.attrs?.units || '').toLowerCase().includes(q);
    });
    $('varCount').textContent = String(names.length);
    if (!names.length) { list.innerHTML = '<div class="list-empty">无匹配变量</div>'; return; }

    const groups = [
      ['二维 / 地面变量', names.filter(n => !data.is3D(n))],
      ['三维 / 多层变量', names.filter(n => data.is3D(n))]
    ];
    list.innerHTML = groups.filter(g => g[1].length).map(([title, items]) => `
      <div class="var-group">${title}</div>
      ${items.map(n => {
        const v = data.vars[n];
        const u = String(v.attrs?.units || '').replace(/\u0000/g, '').trim();
        const d = String(v.attrs?.description || '').replace(/\u0000/g, '').trim();
        const is3 = data.is3D(n);
        const tag = n.length <= 6 ? n : n.slice(0, 6);
        return `<div class="var-item ${n === S.varName ? 'active' : ''}" data-var="${escapeHTML(n)}" title="${escapeHTML(n)} — ${escapeHTML(d)}">
          <div class="var-icon ${is3 ? 'd3' : ''}">${escapeHTML(tag)}</div>
          <div class="var-info"><div class="var-name">${escapeHTML(n)}</div><div class="var-desc">${escapeHTML(d || n)}</div></div>
          <div class="var-unit">${escapeHTML(u)}</div>
        </div>`;
      }).join('')}`).join('');

    list.querySelectorAll('.var-item').forEach(el => {
      el.addEventListener('click', () => selectVar(el.dataset.var));
    });
  }

  function selectVar(name) {
    if (!S.data || !S.data.vars[name]) return;
    S.varName = name;
    S.levelIdx = 0;
    const is3 = S.data.is3D(name);
    S.has3D = is3;

    const levelField = $('levelField');
    levelField.hidden = !is3;
    if (is3) {
      const nz = S.data.dims.bottom_top || 1;
      $('levelSlider').max = Math.max(0, nz - 1);
      $('levelSlider').value = 0;
      $('levelSlider').disabled = nz <= 1;
      $('levelLabel').textContent = S.data.levelNames[0] || `第 1 层`;
    }

    S.cmap = Colormaps.suggest(name);
    $('colormapSel').value = S.cmap;
    const v = S.data.vars[name];
    $('viewVar').textContent = name;
    $('viewDesc').textContent = [v.attrs?.description, v.attrs?.units ? `单位：${String(v.attrs.units).replace(/\u0000/g, '').trim()}` : '']
      .filter(Boolean).join(' · ') || '选择一个变量进行展示';

    renderVarList($('varSearch').value);
    refreshSlice();
  }

  function refreshSlice() {
    if (!S.data || !S.varName) return;
    S.slice = S.data.getSlice(S.varName, S.timeIdx, S.levelIdx);
    if (!S.slice) return;
    if (S.autoRange) { S.min = S.slice.min; S.max = S.slice.max; }
    syncRangeUI();
    S.offscreen = buildOffscreen(S.slice, S.min, S.max);
    $('emptyHint').hidden = true;
    draw();
    drawColorbar();
    updateStats();
  }

  /* ---------------- 地理范围与画布 ---------------- */
  function computeGeo() {
    const d = S.data;
    if (!d || !d.lat || !d.lon) return null;
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    const lat = d.lat, lon = d.lon;
    for (let i = 0; i < lat.length; i++) {
      const la = lat[i], lo = lon[i];
      if (!Number.isFinite(la) || !Number.isFinite(lo)) continue;
      if (la < minLat) minLat = la; if (la > maxLat) maxLat = la;
      if (lo < minLon) minLon = lo; if (lo > maxLon) maxLon = lo;
    }
    if (!Number.isFinite(minLon)) return null;
    return { minLon, maxLon, minLat, maxLat,
      midLon: (minLon + maxLon) / 2, midLat: (minLat + maxLat) / 2,
      cosMid: Math.max(0.25, Math.cos((minLat + maxLat) / 2 * Math.PI / 180)) };
  }

  function resize() {
    const wrap = $('canvasWrap');
    const r = wrap.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    S.W = r.width; S.H = r.height;
    draw();
  }

  function viewParams() {
    const g = S.geo;
    if (!g) return null;
    const pad = 46;
    const availW = Math.max(40, S.W - pad * 2);
    const availH = Math.max(40, S.H - pad * 2);
    const lonSpan = (g.maxLon - g.minLon) * g.cosMid;
    const latSpan = g.maxLat - g.minLat;
    const scale = Math.min(availW / (lonSpan || 1), availH / (latSpan || 1));
    return {
      g, pad, availW, availH, scale,
      cx: pad + availW / 2, cy: pad + availH / 2,
      mapX(lon) { return this.cx + (lon - g.midLon) * g.cosMid * scale * S.zoom + S.panX; },
      mapY(lat) { return this.cy - (lat - g.midLat) * scale * S.zoom + S.panY; },
      invX(px) { return g.midLon + (px - this.cx - S.panX) / (g.cosMid * scale * S.zoom); },
      invY(py) { return g.midLat - (py - this.cy - S.panY) / (scale * S.zoom); }
    };
  }

  /* ---------------- 离屏填色 ---------------- */
  function buildOffscreen(slice, min, max) {
    const off = document.createElement('canvas');
    off.width = slice.nx; off.height = slice.ny;
    const octx = off.getContext('2d');
    const img = octx.createImageData(slice.nx, slice.ny);
    const lut = Colormaps.getLUT(S.cmap);
    const span = (max - min) || 1;
    const vals = slice.values;
    for (let i = 0; i < vals.length; i++) {
      const p = i * 4;
      const v = vals[i];
      if (!Number.isFinite(v)) { img.data[p + 3] = 0; continue; }
      let t = (v - min) / span;
      t = t < 0 ? 0 : (t > 1 ? 1 : t);
      const li = (t * 255 | 0) * 4;
      img.data[p] = lut[li]; img.data[p + 1] = lut[li + 1];
      img.data[p + 2] = lut[li + 2]; img.data[p + 3] = 255;
    }
    octx.putImageData(img, 0, 0);
    return off;
  }

  /* ---------------- 主绘制 ---------------- */
  function draw() {
    if (!S.W) return;
    ctx.clearRect(0, 0, S.W, S.H);
    ctx.fillStyle = '#f7fafc'; ctx.fillRect(0, 0, S.W, S.H);
    if (!S.slice || !S.geo) return;
    const vp = viewParams();
    const g = vp.g;
    const x0 = vp.mapX(g.minLon), x1 = vp.mapX(g.maxLon);
    const y0 = vp.mapY(g.maxLat), y1 = vp.mapY(g.minLat);

    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, S.W, S.H); ctx.clip();
    ctx.imageSmoothingEnabled = S.smooth;
    ctx.drawImage(S.offscreen, x0, y0, x1 - x0, y1 - y0);

    if (S.contour) drawContours(vp);
    if (S.wind) drawWind(vp);
    if (S.grid) drawGraticule(vp);

    ctx.restore();
    // 边框
    ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1;
    ctx.strokeRect(x0 + .5, y0 + .5, x1 - x0 - 1, y1 - y0 - 1);
    // 四角坐标
    ctx.fillStyle = '#475569'; ctx.font = '10px Consolas, monospace';
    ctx.textAlign = 'left'; ctx.fillText(fmt(g.minLon, 1) + '°E', x0, y1 + 14);
    ctx.textAlign = 'right'; ctx.fillText(fmt(g.maxLon, 1) + '°E', x1, y1 + 14);
    ctx.textAlign = 'left'; ctx.fillText(fmt(g.maxLat, 1) + '°N', x0 + 4, y0 - 6);
    ctx.textAlign = 'right'; ctx.fillText(fmt(g.minLat, 1) + '°N', x1, y1 - 6);
    $('zoomLabel').textContent = Math.round(S.zoom * 100) + '%';
  }

  function niceStep(span, target) {
    const raw = span / target;
    const mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    const rel = raw / mag;
    return (rel <= 1 ? 1 : rel <= 2 ? 2 : rel <= 5 ? 5 : 10) * mag;
  }

  function drawGraticule(vp) {
    const g = vp.g;
    const stepLon = niceStep(g.maxLon - g.minLon, 6);
    const stepLat = niceStep(g.maxLat - g.minLat, 5);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,.35)';
    ctx.fillStyle = 'rgba(20,36,56,.75)';
    ctx.font = '10px Consolas, monospace';
    ctx.lineWidth = .8;
    ctx.setLineDash([4, 4]);
    for (let lon = Math.ceil(g.minLon / stepLon) * stepLon; lon <= g.maxLon; lon += stepLon) {
      const x = vp.mapX(lon);
      ctx.beginPath(); ctx.moveTo(x, vp.mapY(g.maxLat)); ctx.lineTo(x, vp.mapY(g.minLat)); ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(fmt(lon, stepLon < 1 ? 1 : 0) + '°', x, vp.mapY(g.minLat) - 4);
    }
    for (let lat = Math.ceil(g.minLat / stepLat) * stepLat; lat <= g.maxLat; lat += stepLat) {
      const y = vp.mapY(lat);
      ctx.beginPath(); ctx.moveTo(vp.mapX(g.minLon), y); ctx.lineTo(vp.mapX(g.maxLon), y); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(fmt(lat, stepLat < 1 ? 1 : 0) + '°', vp.mapX(g.minLon) - 5, y);
      ctx.textBaseline = 'alphabetic';
    }
    ctx.restore();
  }

  function drawWind(vp) {
    let pairU = null, pairV = null;
    const vars = S.data.vars;
    if (S.varName === 'U' && vars.V) { pairU = 'U'; pairV = 'V'; }
    else if (S.varName === 'V' && vars.U) { pairU = 'U'; pairV = 'V'; }
    else if (S.varName === 'U10' && vars.V10) { pairU = 'U10'; pairV = 'V10'; }
    else if (S.varName === 'V10' && vars.U10) { pairU = 'U10'; pairV = 'V10'; }
    else if (vars.U && vars.V) { pairU = 'U'; pairV = 'V'; }
    else if (vars.U10 && vars.V10) { pairU = 'U10'; pairV = 'V10'; }
    if (!pairU) return;

    const wind = S.data.getWind(pairU, pairV, S.timeIdx, S.levelIdx);
    if (!wind) return;
    const { u, v, nx, ny } = wind;
    const lat = S.data.lat, lon = S.data.lon;
    let maxSpeed = 0;
    for (let i = 0; i < u.length; i++) {
      const sp = Math.hypot(u[i] || 0, v[i] || 0);
      if (sp > maxSpeed) maxSpeed = sp;
    }
    if (maxSpeed <= 0) maxSpeed = 1;
    const stepI = Math.max(1, Math.round(nx / 24));
    const stepJ = Math.max(1, Math.round(ny / 18));
    ctx.save();
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = 'rgba(255,255,255,.92)';
    ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 3;
    for (let j = Math.floor(stepJ / 2); j < ny; j += stepJ) {
      for (let i = Math.floor(stepI / 2); i < nx; i += stepI) {
        const idx = j * nx + i;
        const uu = u[idx], vv = v[idx];
        if (!Number.isFinite(uu) || !Number.isFinite(vv)) continue;
        const px = vp.mapX(lon[idx]), py = vp.mapY(lat[idx]);
        if (px < 0 || px > S.W || py < 0 || py > S.H) continue;
        const speed = Math.hypot(uu, vv);
        const len = Math.max(5, Math.min(19, 5 + (speed / maxSpeed) * 14));
        const ang = Math.atan2(-vv, uu);
        const ex = px + Math.cos(ang) * len, ey = py + Math.sin(ang) * len;
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(ex, ey); ctx.stroke();
        // 箭头
        const ah = Math.max(3, len * .32);
        const a1 = ang + 2.6, a2 = ang - 2.6;
        ctx.beginPath();
        ctx.moveTo(ex, ey); ctx.lineTo(ex + Math.cos(a1) * ah, ey + Math.sin(a1) * ah);
        ctx.moveTo(ex, ey); ctx.lineTo(ex + Math.cos(a2) * ah, ey + Math.sin(a2) * ah);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function drawContours(vp) {
    const sl = S.slice;
    const { nx, ny, values, lat, lon } = sl;
    const span = (S.max - S.min) || 1;
    const nlev = 9;
    const si = Math.max(1, Math.floor(nx / 80));
    const sj = Math.max(1, Math.floor(ny / 60));
    const pix = (i, j) => {
      const idx = Math.min(ny - 1, j) * nx + Math.min(nx - 1, i);
      return [vp.mapX(lon[idx]), vp.mapY(lat[idx])];
    };
    ctx.save();
    ctx.lineWidth = .7;
    ctx.strokeStyle = 'rgba(15,28,45,.55)';
    for (let l = 1; l <= nlev; l++) {
      const lev = S.min + span * l / (nlev + 1);
      ctx.beginPath();
      for (let j = 0; j + sj < ny; j += sj) {
        for (let i = 0; i + si < nx; i += si) {
          const v00 = values[j * nx + i], v10 = values[j * nx + i + si];
          const v11 = values[(j + sj) * nx + i + si], v01 = values[(j + sj) * nx + i];
          if (![v00, v10, v11, v01].every(Number.isFinite)) continue;
          const bits = (v00 >= lev ? 1 : 0) | (v10 >= lev ? 2 : 0) | (v11 >= lev ? 4 : 0) | (v01 >= lev ? 8 : 0);
          if (bits === 0 || bits === 15) continue;
          const p00 = pix(i, j), p10 = pix(i + si, j), p11 = pix(i + si, j + sj), p01 = pix(i, j + sj);
          const lerp = (p, q, a, b) => {
            const t = Math.abs(b - a) < 1e-12 ? .5 : (lev - a) / (b - a);
            return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
          };
          const pts = [];
          const cross = (p, q, a, b, bit) => {
            if (((bits >> bit) & 1) !== ((bits >> ((bit + 1) % 4)) & 1)) pts.push(lerp(p, q, a, b));
          };
          cross(p00, p10, v00, v10, 0);   // 上边：bit0 vs bit1
          cross(p10, p11, v10, v11, 1);   // 右边：bit1 vs bit2
          cross(p11, p01, v11, v01, 2);   // 下边：bit2 vs bit3
          cross(p01, p00, v01, v00, 3);   // 左边：bit3 vs bit0
          if (pts.length === 2) { ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts[1][0], pts[1][1]); }
          else if (pts.length === 4) {
            ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts[1][0], pts[1][1]);
            ctx.moveTo(pts[2][0], pts[2][1]); ctx.lineTo(pts[3][0], pts[3][1]);
          }
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  /* ---------------- 色标与统计 ---------------- */
  function drawColorbar() {
    const w = cbarCanvas.width, h = cbarCanvas.height;
    cbarCtx.clearRect(0, 0, w, h);
    const lut = Colormaps.getLUT(S.cmap);
    const grad = cbarCtx.createLinearGradient(0, 0, w, 0);
    for (let i = 0; i <= 20; i++) {
      const li = Math.round(i / 20 * 255) * 4;
      grad.addColorStop(i / 20, `rgb(${lut[li]},${lut[li + 1]},${lut[li + 2]})`);
    }
    cbarCtx.fillStyle = grad;
    cbarCtx.fillRect(0, 6, w, h - 16);
    cbarCtx.strokeStyle = '#cbd5e1'; cbarCtx.lineWidth = 1;
    cbarCtx.strokeRect(.5, 6.5, w - 1, h - 17);
    const labels = $('colorbarLabels');
    labels.innerHTML = Array.from({ length: 5 }, (_, i) =>
      `<span>${fmt(S.min + (S.max - S.min) * i / 4)}</span>`).join('');
  }

  function updateStats() {
    if (!S.slice) return;
    $('statMin').textContent = fmt(S.slice.min);
    $('statMax').textContent = fmt(S.slice.max);
    $('statMean').textContent = fmt(S.slice.mean);
    $('statGrid').textContent = `${S.slice.ny}×${S.slice.nx}`;
  }

  function syncRangeUI() {
    $('minInput').value = S.autoRange ? '' : Number(S.min.toFixed(4));
    $('maxInput').value = S.autoRange ? '' : Number(S.max.toFixed(4));
    $('minInput').disabled = S.autoRange;
    $('maxInput').disabled = S.autoRange;
    $('btnAutoRange').classList.toggle('active', S.autoRange);
    $('rangeMode').textContent = S.autoRange ? '自动' : '自定义';
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindEvents() {
    $('btnDemo').addEventListener('click', () => { try { useData(new WRFData().loadDemo()); } catch (e) { toast(e.message, true); } });
    $('btnJJJ').addEventListener('click', loadJJJSample);
    $('btnOpen').addEventListener('click', () => $('fileInput').click());
    $('fileInput').addEventListener('change', e => {
      const f = e.target.files[0]; if (f) loadFile(f);
    });

    $('varSearch').addEventListener('input', e => renderVarList(e.target.value));

    $('timeSlider').addEventListener('input', e => {
      S.timeIdx = +e.target.value;
      $('timeLabel').textContent = S.data.times[S.timeIdx] || '—';
      refreshSlice();
    });
    $('levelSlider').addEventListener('input', e => {
      S.levelIdx = +e.target.value;
      $('levelLabel').textContent = S.data.levelNames[S.levelIdx] || `第 ${S.levelIdx + 1} 层`;
      refreshSlice();
    });
    $('levelDown').addEventListener('click', () => { $('levelSlider').stepDown(); $('levelSlider').dispatchEvent(new Event('input')); });
    $('levelUp').addEventListener('click', () => { $('levelSlider').stepUp(); $('levelSlider').dispatchEvent(new Event('input')); });

    $('btnPlay').addEventListener('click', () => {
      if (!S.data || S.data.times.length <= 1) return;
      S.playing = !S.playing;
      $('btnPlay').textContent = S.playing ? '❚❚' : '▶';
      if (S.playing) {
        S.timer = setInterval(() => {
          S.timeIdx = (S.timeIdx + 1) % S.data.times.length;
          $('timeSlider').value = S.timeIdx;
          $('timeLabel').textContent = S.data.times[S.timeIdx];
          refreshSlice();
        }, 650);
      } else clearInterval(S.timer);
    });

    $('colormapSel').addEventListener('change', e => {
      S.cmap = e.target.value;
      S.offscreen = buildOffscreen(S.slice, S.min, S.max);
      draw(); drawColorbar();
    });
    $('chkSmooth').addEventListener('change', e => { S.smooth = e.target.checked; draw(); });
    $('chkContour').addEventListener('change', e => { S.contour = e.target.checked; draw(); });
    $('chkWind').addEventListener('change', e => { S.wind = e.target.checked; draw(); });
    $('chkGrid').addEventListener('change', e => { S.grid = e.target.checked; draw(); });

    $('btnAutoRange').addEventListener('click', () => {
      S.autoRange = true;
      if (S.slice) { S.min = S.slice.min; S.max = S.slice.max; }
      syncRangeUI(); S.offscreen = buildOffscreen(S.slice, S.min, S.max); draw(); drawColorbar();
    });
    [['minInput', 'min'], ['maxInput', 'max']].forEach(([id, key]) => {
      $(id).addEventListener('change', e => {
        const v = parseFloat(e.target.value);
        if (!Number.isFinite(v)) return;
        S[key] = v; S.autoRange = false; syncRangeUI();
        S.offscreen = buildOffscreen(S.slice, S.min, S.max); draw(); drawColorbar();
      });
    });

    $('btnZoomIn').addEventListener('click', () => zoomBy(1.25));
    $('btnZoomOut').addEventListener('click', () => zoomBy(1 / 1.25));
    $('btnReset').addEventListener('click', () => { S.zoom = 1; S.panX = 0; S.panY = 0; draw(); });

    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      const f = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      // 以鼠标位置为中心缩放
      const vp = viewParams();
      if (!vp) return;
      const lon = vp.invX(mx), lat = vp.invY(my);
      S.zoom = Math.max(.5, Math.min(12, S.zoom * f));
      const vp2 = viewParams();
      S.panX += mx - vp2.mapX(lon);
      S.panY += my - vp2.mapY(lat);
      draw();
    }, { passive: false });

    canvas.addEventListener('mousedown', e => {
      S.drag = { x: e.clientX, y: e.clientY, px: S.panX, py: S.panY };
      canvas.style.cursor = 'grabbing';
    });
    window.addEventListener('mousemove', e => {
      if (S.drag) {
        S.panX = S.drag.px + (e.clientX - S.drag.x);
        S.panY = S.drag.py + (e.clientY - S.drag.y);
        draw();
      }
    });
    window.addEventListener('mouseup', () => { S.drag = null; canvas.style.cursor = 'crosshair'; });

    canvas.addEventListener('mousemove', showTooltip);
    canvas.addEventListener('mouseleave', () => { $('tooltip').hidden = true; });

    // 拖放文件
    const wrap = $('canvasWrap');
    ['dragenter', 'dragover'].forEach(ev => wrap.addEventListener(ev, e => { e.preventDefault(); wrap.style.outline = '2px dashed #1f6feb'; }));
    ['dragleave', 'drop'].forEach(ev => wrap.addEventListener(ev, e => { e.preventDefault(); wrap.style.outline = ''; }));
    wrap.addEventListener('drop', e => {
      const f = e.dataTransfer.files[0];
      if (f) loadFile(f);
    });

    window.addEventListener('resize', resize);
  }

  function zoomBy(f) {
    S.zoom = Math.max(.5, Math.min(12, S.zoom * f));
    draw();
  }

  async function loadFile(file) {
    toast('正在解析 ' + file.name + ' …');
    try {
      const d = new WRFData();
      await d.loadFile(file);
      useData(d);
    } catch (e) { toast('载入失败：' + e.message, true); }
  }

  async function loadJJJSample() {
    const url = 'data/wrfout_d01_2026-11-21_00-00-00.nc';
    toast('正在载入京津冀 WRF 样例（约 20 MB）…');
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const buf = await resp.arrayBuffer();
      const d = new WRFData();
      await d.loadFile({ name: 'wrfout_d01_京津冀.nc', size: buf.byteLength, arrayBuffer: async () => buf });
      useData(d);
    } catch (e) {
      toast('样例载入失败：' + e.message + '（请通过本地服务访问，勿直接双击 HTML）', true);
    }
  }

  function showTooltip(e) {
    const tip = $('tooltip');
    if (!S.slice || !S.geo || S.drag) { tip.hidden = true; return; }
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const vp = viewParams();
    const g = vp.g;
    if (mx < vp.mapX(g.minLon) || mx > vp.mapX(g.maxLon) || my < vp.mapY(g.maxLat) || my > vp.mapY(g.minLat)) {
      tip.hidden = true; return;
    }
    const lon = vp.invX(mx), lat = vp.invY(my);
    // 以经纬度线性近似定位最近网格点，再局部搜索精确点
    const fx = (lon - g.minLon) / ((g.maxLon - g.minLon) || 1);
    const fy = (g.maxLat - lat) / ((g.maxLat - g.minLat) || 1);
    let bi = Math.round(fx * (S.slice.nx - 1)), bj = Math.round(fy * (S.slice.ny - 1));
    let best = Infinity, bestIdx = -1;
    const R = 4;
    for (let j = Math.max(0, bj - R); j <= Math.min(S.slice.ny - 1, bj + R); j++) {
      for (let i = Math.max(0, bi - R); i <= Math.min(S.slice.nx - 1, bi + R); i++) {
        const idx = j * S.slice.nx + i;
        const d = Math.pow(S.data.lon[idx] - lon, 2) + Math.pow(S.data.lat[idx] - lat, 2);
        if (d < best) { best = d; bestIdx = idx; }
      }
    }
    if (bestIdx < 0) { tip.hidden = true; return; }
    const val = S.slice.values[bestIdx];
    const unit = S.slice.units ? ` ${S.slice.units}` : '';
    tip.innerHTML = `
      <div class="tt-var">${escapeHTML(S.varName)}</div>
      <div class="tt-row"><span class="tt-k">数值</span><span class="tt-v">${fmt(val)}${escapeHTML(unit)}</span></div>
      <div class="tt-row"><span class="tt-k">纬度</span><span class="tt-v">${fmt(S.data.lat[bestIdx], 2)}°N</span></div>
      <div class="tt-row"><span class="tt-k">经度</span><span class="tt-v">${fmt(S.data.lon[bestIdx], 2)}°E</span></div>`;
    tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = mx + 14, top = my;
    if (left + tw > S.W - 8) left = mx - tw - 14;
    if (top - th / 2 < 4) top = th / 2 + 4;
    if (top + th / 2 > S.H - 4) top = S.H - th / 2 - 4;
    tip.style.left = left + 'px'; tip.style.top = top + 'px';
  }

  /* ---------------- 启动 ---------------- */
  bindEvents();
  resize();
  // 支持 ?demo=1 自动载入演示数据（便于分享链接与自动化测试）
  if (/[?&]demo=1/.test(location.search)) {
    try { useData(new WRFData().loadDemo()); } catch (e) { toast(e.message, true); }
  } else if (/[?&]jjj=1/.test(location.search)) {
    loadJJJSample();
  }
})();
