// ==UserScript==
// @name         巨擎快速報工
// @author       巨擎水電工程行
// @namespace    giant-nav
// @version      3.6
// @description  登入後自動開到預定報工新增；只輸入 施工號碼／施工地點／時段，其餘自動帶入。不自動存檔。
// @match        https://service.taipower.com.tw/ndcis/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        unsafeWindow
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @connect      nominatim.openstreetmap.org
// @run-at       document-idle
// @inject-into  page
// ==/UserScript==

(function () {
  'use strict';

  /* ===== 相容層：iPhone Userscripts 等沒有 GM_ 函式的環境，改用 localStorage / fetch ===== */
  const G = typeof globalThis !== 'undefined' ? globalThis : window;
  if (typeof GM_getValue !== 'function') {
    G.GM_getValue = (k, d) => { try { const v = localStorage.getItem('gqr_' + k); return v === null ? d : v; } catch (e) { return d; } };
    G.GM_setValue = (k, v) => { try { localStorage.setItem('gqr_' + k, v); } catch (e) {} };
  }
  if (typeof GM_setClipboard !== 'function') G.GM_setClipboard = t => { try { navigator.clipboard.writeText(t); } catch (e) {} };
  if (typeof GM_xmlhttpRequest !== 'function') G.GM_xmlhttpRequest = o => {
    const ctl = new AbortController(); const tid = setTimeout(() => { ctl.abort(); o.ontimeout && o.ontimeout(); }, o.timeout || 8000);
    fetch(o.url, { method: o.method || 'GET', headers: o.headers, signal: ctl.signal })
      .then(r => r.text()).then(t => { clearTimeout(tid); o.onload && o.onload({ responseText: t }); })
      .catch(() => { clearTimeout(tid); o.onerror && o.onerror(); });
  };
  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  let FD = document, FWIN = W;          // 表單所在的 document / window（可能在 iframe 裡）
  const jq = () => FWIN.jQuery || W.jQuery;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const dbg = (...a) => console.log('%c[巨擎快速報工]', 'color:#e67e22', ...a);

  /* ================= 設定（可在面板 ⚙ 編輯） ================= */
  const CFG_KEY = 'ndcis_cfg_v1';
  const CFG_DEFAULT = {
    areas: [
      { name: '沙鹿', dept: '0353', insp: '240097', note: '陳溢聰' },
      { name: '龍井', dept: '0354', insp: '972380', note: '李祈賢' },
      { name: '中港', dept: '0115', insp: '655264', note: '王韋迪' },
    ],
    contractor: '19937422', team: 'A01', check: 'N', content: '接戶線工作',
    hourFrom: 8, hourTo: 19, clickLen: 60,
    autoNav: true, pin: '', acct: '', pwd: '',
  };
  const loadCfg = () => {
    const c = Object.assign({}, CFG_DEFAULT, JSON.parse(GM_getValue(CFG_KEY, '{}')));
    (c.areas || []).forEach(a => { if (a.name === '沙鹿' && a.insp === '188211') { a.insp = '240097'; a.note = '陳溢聰'; } });  // 沙鹿檢驗員換人
    if (+c.hourTo === 18 && !JSON.parse(GM_getValue(CFG_KEY, '{}')).clickLen) c.hourTo = 19;  // v0.9 舊設定升級
    return c;
  };
  let CFG, AREAS, FIXED, HOUR_FROM, HOUR_TO, CLICK;
  const STEP = 0.5;   // 30 分鐘一格
  function applyCfg() {
    CFG = loadCfg();
    AREAS = {}; CFG.areas.forEach(a => { if (a.name) AREAS[a.name] = a; });
    FIXED = { contractor: CFG.contractor, team: CFG.team, check: CFG.check, content: CFG.content };
    HOUR_FROM = +CFG.hourFrom; HOUR_TO = +CFG.hourTo; CLICK = Math.max(30, +CFG.clickLen || 60) / 60;
  }
  applyCfg();
  const enc = v => v ? btoa(unescape(encodeURIComponent(v))) : '';
  const dec = v => { try { return v ? decodeURIComponent(escape(atob(v))) : ''; } catch (e) { return ''; } };

  /* ================= 欄位（實際 ID，jQuery Chosen） =================
     DeptNo 部門別 / InsptNo 檢驗員(→InsptNoName) / CntrNo 承攬商 / CtorClassCode 工作班
     SupvName 領班 / EqpYn 設備查核 / ConsNo 施工號碼 / ConsAddr 施工地點
     PredConsStTime / PredConsEndTime 施工時間                                   */
  const $q = (s, r = document) => [...r.querySelectorAll(s)];
  const byId = id => FD.getElementById(id);
  const norm = t => (t || '').replace(/[*＊\s：:]/g, '');
  function dateInput() {
    const t = FD.querySelector('input[title="預定施工日期"],input[title*="預定施工日"]');
    if (t) return t;
    const lb = $q('td,th', FD).find(e => norm(e.textContent) === '預定施工日期');
    return lb && lb.nextElementSibling && lb.nextElementSibling.querySelector('input[type=text]');
  }
  function setText(el, v) {
    if (!el) return false;
    const $ = jq();
    if ($) $(el).val(v).trigger('input').trigger('change').trigger('blur');
    else { el.value = v; const EV = (el.ownerDocument.defaultView || window).Event; ['input', 'change', 'blur'].forEach(ev => el.dispatchEvent(new EV(ev, { bubbles: true }))); }
    return true;
  }
  // Chosen 下拉：設 <select> 值 → chosen:updated 刷新畫面 → change 觸發系統連動
  async function pick(id, code, wait = 3000) {
    const t0 = Date.now();
    while (Date.now() - t0 < wait) {
      const sel = byId(id);
      if (sel) {
        const o = [...sel.options].find(o => o.value === code) || [...sel.options].find(o => o.value && o.text.trim().startsWith(code + ' '));
        if (o) {
          const $ = jq();
          if ($) $(sel).val(o.value).trigger('chosen:updated').trigger('change');
          else { sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); }
          dbg(id, '✔', o.text); return true;
        }
      }
      await sleep(200);
    }
    dbg(id, '✘ 找不到選項', code); return false;
  }
  const valOf = id => (byId(id) || {}).value || '';


  /* ================= 圖號 → 地址（移植自巨擎導航 GQMap，同一套公式） ================= */
  const BASE_COORDS = {
    'A': [90000, 2750000],  'B': [170000, 2750000], 'C': [250000, 2750000],
    'D': [90000, 2700000],  'E': [170000, 2700000], 'F': [250000, 2700000],
    'G': [170000, 2650000], 'H': [250000, 2650000],
    'J': [90000, 2600000],  'K': [170000, 2600000], 'L': [250000, 2600000],
    'M': [90000, 2550000],  'N': [170000, 2550000], 'O': [250000, 2550000],
    'P': [90000, 2500000],  'Q': [170000, 2500000], 'R': [250000, 2500000],
    'T': [170000, 2450000], 'U': [250000, 2450000],
    'V': [170000, 2400000], 'W': [250000, 2400000]
  };
  const TO_DIGIT = { 'O': '0', 'I': '1', 'L': '1', 'Z': '2', 'A': '4', 'S': '5', 'G': '6', 'B': '8', 'Q': '0', 'D': '0' };
  const TO_LETTER = { '0': 'O', '1': 'I', '8': 'B', '5': 'S', '2': 'Z' };
  function sanitizeTaipowerCode(raw) {
    if (!raw) return '';
    let s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (/^[0-9]/.test(s) && s.length >= 8) s = 'G' + s;
    if (s.length < 9) return raw.toUpperCase();
    const arr = s.split('');
    if (TO_LETTER[arr[0]]) arr[0] = TO_LETTER[arr[0]];
    for (let i = 1; i <= 4; i++) if (TO_DIGIT[arr[i]]) arr[i] = TO_DIGIT[arr[i]];
    for (let i = 5; i <= 6; i++) if (TO_LETTER[arr[i]]) arr[i] = TO_LETTER[arr[i]];
    for (let i = 7; i < arr.length; i++) if (TO_DIGIT[arr[i]]) arr[i] = TO_DIGIT[arr[i]];
    return arr.join('');
  }
  function taipowerToTWD67(code) {
    code = sanitizeTaipowerCode(code);
    if (!code || code.length < 9) return null;
    const zone = code[0];
    if (!BASE_COORDS[zone]) return null;
    const [baseX, baseY] = BASE_COORDS[zone];
    const x_800 = parseInt(code.substring(1, 3), 10), y_500 = parseInt(code.substring(3, 5), 10);
    let subXChar = code[5]; if (subXChar === 'S') subXChar = 'B'; if (subXChar > 'H') subXChar = 'A';
    let subYChar = code[6]; if (subYChar > 'E') subYChar = 'A';
    const subX = subXChar.charCodeAt(0) - 65, subY = subYChar.charCodeAt(0) - 65;
    let offsetX = 0, offsetY = 0;
    if (code.length >= 11) { offsetX = parseInt(code[7], 10) * 10 + parseInt(code[9], 10); offsetY = parseInt(code[8], 10) * 10 + parseInt(code[10], 10); }   // 後 4 碼交錯：X十 Y十 X個 Y個
    else { offsetX = parseInt(code[7], 10) * 10 + 5; offsetY = parseInt(code[8], 10) * 10 + 5; }
    if ([x_800, y_500, offsetX, offsetY].some(isNaN)) return null;
    return [baseX + x_800 * 800 + subX * 100 + offsetX, baseY + y_500 * 500 + subY * 100 + offsetY];
  }
  function twd67ToWGS84(x, y) {
    const A = 0.00001549, B = 0.000006521;
    const x97 = x + 807.8 + A * x + B * y, y97 = y - 248.6 + A * y - B * x;
    const a = 6378137.0, b = 6356752.314245, lon0 = 121.0 * Math.PI / 180, k0 = 0.9999, dx = 250000;
    const e = Math.sqrt(1 - (b * b) / (a * a)), e2 = (e * e) / (1 - e * e);
    const M = y97 / k0;
    const mu = M / (a * (1 - e*e/4 - 3*e*e*e*e/64 - 5*e*e*e*e*e*e/256));
    const e1 = (1 - Math.sqrt(1 - e*e)) / (1 + Math.sqrt(1 - e*e));
    const fp = mu + (3*e1/2 - 27*e1*e1*e1/32)*Math.sin(2*mu) + (21*e1*e1/16 - 55*e1*e1*e1*e1/32)*Math.sin(4*mu) + (151*e1*e1*e1/96)*Math.sin(6*mu);
    const C1 = e2 * Math.pow(Math.cos(fp), 2), T1 = Math.pow(Math.tan(fp), 2);
    const R1 = a * (1 - e*e) / Math.pow(1 - e*e * Math.sin(fp)*Math.sin(fp), 1.5);
    const N1 = a / Math.sqrt(1 - e*e * Math.sin(fp)*Math.sin(fp));
    const D = (x97 - dx) / (N1 * k0);
    const latRad = fp - (N1 * Math.tan(fp) / R1) * ((D*D/2) - (5 + 3*T1 + 10*C1 - 4*C1*C1 - 9*e2)*Math.pow(D,4)/24 + (61 + 90*T1 + 298*C1 + 45*T1*T1 - 252*e2 - 3*C1*C1)*Math.pow(D,6)/720);
    const lonRad = lon0 + (D - (1 + 2*T1 + C1)*Math.pow(D,3)/6 + (5 - 2*C1 + 28*T1 - 3*C1*C1 + 8*e2 + 24*T1*T1)*Math.pow(D,5)/120) / Math.cos(fp);
    return { lat: +(latRad * 180 / Math.PI).toFixed(6), lng: +(lonRad * 180 / Math.PI).toFixed(6) };
  }
  function cleanAndFixAddress(text) {
    if (!text) return '';
    let c = text.replace(/(施工地點|領班|預定施工日期|承攬商|接戶線工作|工作內容|施工時間)/g, '').trim();
    c = c.replace(/^[?ND]?\s*/i, '').trim().replace(/(號\s*)+/g, '號').replace(/號{2,}/g, '號');
    return c;
  }
  const addrCache = {};
  function fetchCleanAddress(lat, lng) {
    const k = lat + ',' + lng;
    if (addrCache[k] !== undefined) return Promise.resolve(addrCache[k]);
    return new Promise(res => {
      GM_xmlhttpRequest({
        method: 'GET', timeout: 8000,
        url: `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`,
        headers: { 'Accept-Language': 'zh-TW' },
        onload: r => {
          try {
            const addr = (JSON.parse(r.responseText).address) || {};
            const road = addr.road || addr.street || '';
            const suburb = addr.suburb || addr.neighbourhood || addr.village || addr.town || addr.city_district || '';
            const hn = addr.house_number ? `${addr.house_number}號` : '';
            const out = road ? cleanAndFixAddress(road + hn) : suburb;
            addrCache[k] = out; res(out);
          } catch (e) { res(''); }
        },
        onerror: () => res(''), ontimeout: () => res(''),
      });
    });
  }


  /* ================= 地址 → 圖號（移植自巨擎導航 geocodeAddressToLatLng + coordToPowerCode） ================= */
  function wgs84ToTWD97(lat, lon) {
    const a = 6378137.0, b = 6356752.314245, lon0 = 121 * Math.PI / 180, k0 = 0.9999, dx = 250000;
    const e = Math.sqrt(1 - (b * b) / (a * a)), e2 = e * e / (1 - e * e);
    const phi = lat * Math.PI / 180, lam = lon * Math.PI / 180;
    const n = a / Math.sqrt(1 - e * e * Math.sin(phi) * Math.sin(phi));
    const t = Math.tan(phi) * Math.tan(phi), c = e2 * Math.cos(phi) * Math.cos(phi);
    const A_val = (lam - lon0) * Math.cos(phi);
    const M = a * ((1 - e * e / 4 - 3 * Math.pow(e, 4) / 64 - 5 * Math.pow(e, 6) / 1024) * phi
      - (3 * e * e / 8 + 3 * Math.pow(e, 4) / 32 + 45 * Math.pow(e, 6) / 1024) * Math.sin(2 * phi)
      + (15 * Math.pow(e, 4) / 256 + 45 * Math.pow(e, 6) / 1024) * Math.sin(4 * phi)
      - (35 * Math.pow(e, 6) / 3072) * Math.sin(6 * phi));
    const x = dx + k0 * n * (A_val + (1 - t + c) * Math.pow(A_val, 3) / 6 + (5 - 18 * t + t * t + 72 * c - 58 * e2) * Math.pow(A_val, 5) / 120);
    const y = k0 * (M + n * Math.tan(phi) * (A_val * A_val / 2 + (5 - t + 9 * c + 4 * c * c) * Math.pow(A_val, 4) / 24 + (61 - 58 * t + t * t + 600 * c - 330 * e2) * Math.pow(A_val, 6) / 720));
    return { x, y };
  }
  function twd97ToTWD67(x97, y97) {
    const A = 0.00001549, B = 0.000006521;
    let x = x97 - 828, y = y97 + 207;
    for (let i = 0; i < 4; i++) { x = x97 - (807.8 + A * x + B * y); y = y97 - (-248.6 + A * y - B * x); }
    return { x, y };
  }
  function zoneOfTWD67(x, y) {
    for (const z in BASE_COORDS) { const [bx, by] = BASE_COORDS[z]; if (x >= bx && x < bx + 80000 && y >= by && y < by + 50000) return z; }
    return null;
  }
  function coordToPowerCode(lat, lng) {
    const pt97 = wgs84ToTWD97(lat, lng), p67 = twd97ToTWD67(pt97.x, pt97.y);
    const zone = zoneOfTWD67(p67.x, p67.y);
    if (!zone) return '';
    const [bx, by] = BASE_COORDS[zone];
    const dx = p67.x - bx, dy = p67.y - by;
    const xMap = Math.floor(dx / 800), yMap = Math.floor(dy / 500);
    const remX = dx - xMap * 800, remY = dy - yMap * 500;
    const sxi = Math.floor(remX / 100), syi = Math.floor(remY / 100);
    const subX = String.fromCharCode(65 + Math.min(Math.max(sxi, 0), 7));
    const subY = String.fromCharCode(65 + Math.min(Math.max(syi, 0), 4));
    const ptX = Math.floor((remX - sxi * 100) / 10), ptY = Math.floor((remY - syi * 100) / 10);
    const pad2 = n => String(Math.max(0, n)).padStart(2, '0');
    return `${zone}${pad2(xMap)}${pad2(yMap)}${subX}${subY}${Math.min(Math.max(ptX, 0), 9)}${Math.min(Math.max(ptY, 0), 9)}`;
  }
  function normalizeAddress(str) {
    if (!str) return '';
    let t = String(str).replace(/[０-９Ａ-Ｚａ-ｚ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
    t = t.replace(/臺/g, '台').replace(/[\s,，、]+/g, '');
    return t.replace(/(\d+|[一二三四五六七八九十]+)(樓|[Ff]).*$/, '');
  }
  const GEO_CENTER = { lat: 24.2303, lng: 120.5654 };
  let geoNext = 0;
  async function geoFetchJson(url) {               // Nominatim 每秒最多 1 次
    const now = Date.now(), slot = Math.max(now, geoNext); geoNext = slot + 1100;
    if (slot > now) await sleep(slot - now);
    return new Promise(res => GM_xmlhttpRequest({
      method: 'GET', url, timeout: 8000, headers: { 'Accept-Language': 'zh-TW' },
      onload: r => { try { res(JSON.parse(r.responseText)); } catch (e) { res(null); } },
      onerror: () => res(null), ontimeout: () => res(null),
    }));
  }
  const geoHouseMatch = (r, houseNo) => {
    const hn = r && r.address && r.address.house_number;
    return !!(hn && houseNo) && String(hn).replace(/[號\s]/g, '').replace(/之/g, '-') === houseNo;
  };
  async function geocodeAddressToLatLng(addressStr) {
    const n = normalizeAddress(addressStr);
    if (!n) return null;
    const dm = n.match(/(沙鹿|清水|梧棲|龍井|大肚|大甲|外埔|大安)[區鄉鎮]?/);
    const district = dm ? dm[1] + '區' : '';
    const otherCity = /(彰化|苗栗|南投|新竹|台北|新北|桃園|台南|高雄|嘉義|雲林)[縣市]/.test(n);
    const stripped = n.replace(/^台中市?/, '').replace(/^(沙鹿|清水|梧棲|龍井|大肚|大甲|外埔|大安)[區鄉鎮]?/, '');
    const hm = stripped.match(/(\d+)(?:之(\d+))?號/);
    const houseNo = hm ? hm[1] + (hm[2] ? '-' + hm[2] : '') : '';
    const roadPart = hm ? stripped.slice(0, hm.index) : stripped;
    if (!roadPart) return null;
    const regionText = otherCity ? '' : '台中市' + district;
    const bound = otherCity ? '' : '&viewbox=120.30,24.45,120.70,24.05&bounded=1';
    const base = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=10&countrycodes=tw' + bound;
    const enc = encodeURIComponent;
    const rank = arr => {
      if (!Array.isArray(arr)) return [];
      if (district) return arr;
      const d = r => Math.hypot(parseFloat(r.lat) - GEO_CENTER.lat, parseFloat(r.lon) - GEO_CENTER.lng);
      return arr.slice().sort((a, b) => d(a) - d(b));
    };
    const pickPrecise = arr => { for (const r of rank(arr)) if (geoHouseMatch(r, houseNo)) return r; return null; };
    const done = (r, approx) => ({ lat: parseFloat(r.lat), lng: parseFloat(r.lon), approx });
    if (houseNo) {
      let r = pickPrecise(await geoFetchJson(`${base}&q=${enc(regionText + roadPart + houseNo + '號')}`));
      if (r) return done(r, false);
      r = pickPrecise(await geoFetchJson(`${base}&street=${enc(houseNo + ' ' + roadPart)}` + (district ? `&city=${enc(district)}` : '') + (otherCity ? '' : `&county=${enc('台中市')}`)));
      if (r) return done(r, false);
    }
    const r3 = rank(await geoFetchJson(`${base}&q=${enc(regionText + roadPart)}`))[0];
    return r3 ? done(r3, true) : null;
  }

  /* ================= 狀態 ================= */
  const KEY = 'ndcis_quick_v4';
  const roc = off => { const d = new Date(); d.setDate(d.getDate() + off);
    return String(d.getFullYear() - 1911) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0'); };
  function load() {
    const s = Object.assign({ area: '沙鹿', day: '', next: HOUR_FROM }, JSON.parse(GM_getValue(KEY, '{}')));
    if (s.day !== roc(0)) { s.day = roc(0); s.next = HOUR_FROM; }
    return s;
  }
  const save = s => GM_setValue(KEY, JSON.stringify(s));
  const hh = h => String(Math.floor(h)).padStart(2, '0') + ':' + (h % 1 ? '30' : '00');

  /* ================= 填表 ================= */
  async function fill(inp, log) {
    const ok = (k, v) => log.push((v ? '✔' : '✘') + k);
    const a = AREAS[inp.area];
    ok('施工號碼', setText(byId('ConsNo'), inp.no));
    ok('部門別', await pick('DeptNo', a.dept));
    ok('檢驗員', setText(byId('InsptNo'), a.insp));

    // 承攬商／工作班：表單預設已帶好就不碰（一動就會清掉領班）
    if (valOf('CntrNo') !== FIXED.contractor) {
      ok('承攬商', await pick('CntrNo', FIXED.contractor));
      await sleep(800);   // 等工作班選單重載
    }
    if (valOf('CtorClassCode') !== FIXED.team || !valOf('SupvName')) {
      ok('工作班', await pick('CtorClassCode', FIXED.team, 6000));
      for (let i = 0; i < 15 && !valOf('SupvName'); i++) await sleep(200);
    }
    ok('領班:' + (valOf('SupvName') || '空白！'), !!valOf('SupvName'));

    ok('日期', setText(dateInput(), inp.date));
    ok('時間', setText(byId('PredConsStTime'), hh(inp.s)) && setText(byId('PredConsEndTime'), hh(inp.e)));
    if (inp.addr) ok('地點', setText(byId('ConsAddr'), inp.addr));
    if (!valOf('EqpYn')) ok('設備查核', await pick('EqpYn', FIXED.check));
    const wc = FD.querySelector('textarea[title*="工作內容"]') || $q('textarea', FD).find(t => t.closest('td') && norm(t.closest('td').previousElementSibling?.textContent) === '工作內容');
    if (wc && !wc.value.trim()) ok('工作內容', setText(wc, FIXED.content));
    await sleep(500);
    ok('檢驗員名:' + (valOf('InsptNoName') || '未帶出'), !!valOf('InsptNoName'));
  }

  /* ================= 面板 ================= */
  const CSS = `
  #gqq{position:fixed;right:12px;bottom:12px;z-index:99999;width:320px;background:#fff;border:2px solid #2a7ab0;border-radius:10px;
       font:14px "Microsoft JhengHei",sans-serif;box-shadow:0 4px 14px #0004}
  #gqq .hd{background:#2a7ab0;color:#fff;padding:6px 10px;cursor:move;display:flex;justify-content:space-between;border-radius:7px 7px 0 0}
  #gqq .bd{padding:8px 10px}
  #gqq .lb{font-size:12px;color:#666;margin-top:7px;display:flex;justify-content:space-between}
  #gqq input{width:100%;box-sizing:border-box;padding:6px;font-size:17px;border:1px solid #aaa;border-radius:4px}
  #gqq .chips{display:flex;flex-wrap:wrap;gap:4px}
  #gqq .c{padding:4px 8px;border:1px solid #2a7ab0;border-radius:12px;cursor:pointer;color:#2a7ab0;background:#fff;user-select:none}
  #gqq .c.on{background:#2a7ab0;color:#fff}
  #gqq .hours{display:grid;grid-template-columns:repeat(6,1fr);row-gap:6px;justify-items:stretch;touch-action:none;user-select:none}
  #gqq .cell{display:flex;justify-content:center;padding:2px 0}
  #gqq .cell.band{background:#fde3cc}
  #gqq .cell.bandL{background:linear-gradient(90deg,transparent 50%,#fde3cc 50%)}
  #gqq .cell.bandR{background:linear-gradient(90deg,#fde3cc 50%,transparent 50%)}
  #gqq .hint{font-size:12px;color:#e67e22;text-align:center;height:16px;margin-top:2px}
  #gqq .hr{width:40px;height:40px;border-radius:50%;border:2px solid #cfd8de;display:flex;align-items:center;justify-content:center;
           font-size:16px;font-weight:bold;color:#555;cursor:pointer;user-select:none;background:#fff;transition:.1s}
  #gqq .hr:hover{border-color:#e67e22}
  #gqq .hr.st{background:#e67e22;border-color:#e67e22;color:#fff}
  #gqq .hr.in{background:transparent;border-color:transparent;color:#b85c0c}
  #gqq .hr.pend{background:#fff;border-color:#e67e22;color:#e67e22;box-shadow:0 0 0 3px #fde3cc}
  #gqq .hr.half{background:linear-gradient(90deg,#fde3cc 50%,#fff 50%);border-color:#f0a35e}
  #gqq .hr.dis{opacity:.3;pointer-events:none}
  #gqq .nud{display:flex;gap:4px;margin-top:6px}
  #gqq .nud button{flex:1;font-size:12px;padding:3px 0;cursor:pointer;border:1px solid #ccc;border-radius:12px;background:#fafafa;color:#666}
  #gqq .tv{font-size:16px;font-weight:bold;color:#e67e22}
  #gqq .go{width:100%;padding:8px;margin-top:10px;font-size:16px;background:#e67e22;color:#fff;border:0;border-radius:6px;cursor:pointer}
  #gqq .msg{font-size:12px;color:#2a7ab0;margin-top:4px;word-break:break-all}
  #gqq.min .bd{display:none}
  #gqq.mob{position:absolute;right:auto;bottom:auto;width:390px;transform-origin:0 0;border-radius:14px 14px 0 0;border-width:2px 0 0 0;font-size:15px}
  #gqq.mob .bd{overflow:auto}
  #gqq.mob .hd{padding:10px 14px;font-size:17px;cursor:default}
  #gqq.mob #q-min,#gqq.mob #q-cfg{font-size:22px;padding:0 6px}
  #gqq.mob input{font-size:18px;padding:8px}
  #gqq.mob .hr{width:46px;height:46px;font-size:18px}
  #gqq.mob .c{padding:6px 12px;font-size:15px}
  #gqq.mob .go{padding:12px;font-size:18px}
  #gqq .qbar{display:flex;align-items:center;gap:6px;font-size:12px;color:#666}
  #gqq .mini2{font-size:13px;padding:3px 10px;cursor:pointer;border:1px solid #e67e22;border-radius:12px;background:#fff7ef;color:#c0640c}
  #gqq .qlist{max-height:150px;overflow:auto;border:1px solid #dde6ec;border-radius:6px;margin-top:4px;font-size:12px}
  #gqq .qi{padding:4px 6px;cursor:pointer;border-bottom:1px solid #eef3f6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #gqq .qi:hover{background:#f4f9fc}
  #gqq .qi.cur{background:#fde3cc;font-weight:bold}
  #gqq .qi.done{color:#aaa;text-decoration:line-through}
  #gqq .qi.warn::after{content:' ⚠';color:#c0392b}
  #gqq .mini{font-size:11px;padding:0 6px;margin-left:6px;cursor:pointer;border:1px solid #2a7ab0;border-radius:8px;background:#fff;color:#2a7ab0}
  #gqq .gpre{display:flex;align-items:center;border:1px solid #aaa;border-radius:4px;overflow:hidden}
  #gqq .gpre span{padding:6px 8px;background:#2a7ab0;color:#fff;font-size:17px;font-weight:bold}
  #gqq .gpre input{border:0;border-radius:0;text-transform:uppercase}`;

  /* ================= 工單佇列（巨擎導航匯入） ================= */
  const QKEY = 'ndcis_queue_v1';
  const qLoad = () => { try { return JSON.parse(GM_getValue(QKEY, 'null')); } catch (e) { return null; } };
  const qSave = q => GM_setValue(QKEY, JSON.stringify(q));
  function parseOrders(text) {
    const dm = text.match(/(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
    const date = dm ? String(+dm[1] - 1911) + dm[2].padStart(2, '0') + dm[3].padStart(2, '0') : roc(0);
    const items = [];
    text.split(/\r?\n/).forEach(line => {
      const m = line.match(/#\s*(\d+)\s*[|｜]\s*(?:(\d{1,2})(?::(\d{2}))?\s*[-~～]\s*(\d{1,2})(?::(\d{2}))?)?\s*(.*)$/);
      if (!m) return;
      let sH, eH, warn = false;
      if (m[2] !== undefined) {
        sH = +m[2] + (m[3] === '30' ? 0.5 : 0); eH = +m[4] + (m[5] === '30' ? 0.5 : 0);
        if (eH <= sH) { eH = sH + 1; warn = true; }     // 例如 09-09 → 當 1 小時，標 ⚠
      } else { warn = true; }                            // 沒寫時間 → 載入時沿用目前時段，標 ⚠
      let rest = m[6].replace(/\[ND\]/gi, '').trim(), code = '', addr = rest;
      if (/^📍?\s*地址導航/.test(rest)) addr = rest.replace(/^📍?\s*地址導航\s*/, '');
      else {
        const tk = rest.split(/\s+/)[0];
        const clean = tk.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (clean.length >= 8 && /\d{3,}/.test(clean)) { code = sanitizeTaipowerCode(/^\d/.test(clean) ? 'G' + clean : clean); addr = rest.slice(tk.length).trim(); }
      }
      items.push({ n: +m[1], s: sH, e: eH, code, addr, warn, done: false });
    });
    return { date, items, cur: 0 };
  }

  function build() {
    if (document.getElementById('gqq')) return;
    const s = load();
    const st0 = Math.min(s.next, HOUR_TO - 1);
    if (!AREAS[s.area]) s.area = Object.keys(AREAS)[0];
    const st = { area: s.area, date: roc(0), s: st0, e: Math.min(st0 + CLICK, HOUR_TO) };
    if (!document.getElementById('gqq-css')) {
      const c = document.createElement('style'); c.id = 'gqq-css'; c.textContent = CSS; document.head.appendChild(c);
    }
    const p = document.createElement('div'); p.id = 'gqq';
    let hrs = '';
    for (let i = HOUR_FROM; i <= HOUR_TO; i++) hrs += `<div class="cell" data-c="${i}"><div class="hr" data-h="${i}">${i}</div></div>`;
    p.innerHTML = `
      <div class="hd"><b>⚡巨擎快速報工</b><span><span id="q-cfg" style="cursor:pointer;margin-right:12px" title="設定">⚙</span><span id="q-min" style="cursor:pointer">－</span></span></div>
      <div class="bd">
        <div class="qbar"><button id="q-imp" class="mini2">📋 貼上巨擎導航工單</button><span id="q-qinfo"></span><button id="q-qclr" class="mini" style="display:none">清除</button></div>
        <div id="q-list" class="qlist" style="display:none"></div>
        <div class="lb">地區</div><div class="chips" id="q-area"></div>
        <div class="lb">日期</div><div class="chips" id="q-date"></div>
        <div class="lb">施工號碼</div><input id="q-no" name="gq_cons_${Date.now()}" inputmode="numeric" autocomplete="gq-nofill" spellcheck="false">
        <div class="lb">圖號座標</div>
        <div class="gpre"><span id="q-zone" title="區碼：開頭打英文字母就會換；欄位清空按退格回到 G">G</span><input id="q-pole" name="gq_pole_${Date.now()}" autocomplete="gq-nofill" spellcheck="false" placeholder="4236BD50（開頭打字母可換區碼）" maxlength="12"></div>
        <div class="lb"><span>地址（輸入圖號自動帶）<button id="q-a2p" class="mini" title="用地址反查圖號">📍→圖號</button></span><span id="q-geo" style="color:#e67e22"></span></div><input id="q-addr" name="gq_addr_${Date.now()}" autocomplete="gq-nofill" spellcheck="false" placeholder="大肚區追分段1027-1地號">
        <div class="lb" style="margin-top:3px">施工地點預覽：<b id="q-prev" style="color:#2a7ab0"></b></div>
        <div class="lb"><span>施工時間（點開始 → 點結束，或按住拖曳）</span><span class="tv" id="q-tv"></span></div>
        <div class="hours" id="q-hours">${hrs}</div>
        <div class="hint" id="q-hint"></div>
        <div class="nud"><button data-n="s-">起 −30分</button><button data-n="s+">起 ＋30分</button><button data-n="e-">迄 −30分</button><button data-n="e+">迄 ＋30分</button></div>
        <button class="go" id="q-go">填入表單 (Enter)</button>
        <div class="msg" id="q-msg"></div>
      </div>`;
    if (MOBILE) { p.classList.add('mob'); document.documentElement.appendChild(p); } else document.body.appendChild(p);
    const $ = id => p.querySelector('#' + id);

    function render() {
      $('q-area').innerHTML = Object.keys(AREAS).map(k =>
        `<span class="c${k === st.area ? ' on' : ''}" data-a="${k}" title="${AREAS[k].dept} ${AREAS[k].insp} ${AREAS[k].note || ''}">${k}</span>`).join('');
      const dates = [[roc(0), '今天'], [roc(1), '明天']];
      if (st.date && !dates.some(d => d[0] === st.date)) dates.push([st.date, '工單']);
      $('q-date').innerHTML = dates.map(([v, t]) =>
        `<span class="c${v === st.date ? ' on' : ''}" data-d="${v}">${t} ${v}</span>`).join('');
      const pend = st.pend;                       // 已點開始、等結束
      const S = st.s, E = pend ? null : st.e;
      $q('.cell', p).forEach(c => {
        const h = +c.dataset.c, g = c.firstElementChild;
        c.classList.remove('band', 'bandL', 'bandR'); g.classList.remove('st', 'in', 'half', 'pend');
        if (pend) { if (h === Math.floor(S)) g.classList.add('pend'); return; }
        const isS = h === Math.floor(S), isE = h === Math.ceil(E);
        if (isS || isE) g.classList.add('st');
        else if (h > S && h < E) { g.classList.add('in'); c.classList.add('band'); }
        if (isS && E > h) c.classList.add('bandL');
        if (isE && S < h) c.classList.add('bandR');
        // 換行處的帶子接起來
        if (h > S && h < E) c.classList.add('band');
      });
      $('q-tv').textContent = pend ? `${hh(S)} ~ ？` : `${hh(S)} ~ ${hh(E)}`;
      $('q-hint').textContent = pend ? '再點結束時間' : '';
    }
    render();

    p.addEventListener('click', e => {
      const d = e.target.dataset;
      if (d.n) {
        if (st.pend) return;
        const [k, op] = [d.n[0], d.n[1]], dv = op === '+' ? STEP : -STEP;
        if (k === 's') st.s = Math.max(HOUR_FROM, Math.min(st.e - STEP, st.s + dv));
        else st.e = Math.min(HOUR_TO, Math.max(st.s + STEP, st.e + dv));
      } else if (d.a) st.area = d.a; else if (d.d) st.date = d.d; else return;
      render();
    });


    // 圖號：自動補 G、轉大寫、OCR 常見錯字修正（同巨擎導航）；地址接在後面
    // 區碼（同巨擎導航）：預設 G；開頭打英文字母 → 換成該區碼（打 G 等於沒打）
    let zone = 'G';
    const setZone = z => { zone = z; $('q-zone').textContent = z; };
    const poleCode = () => {
      const v = $('q-pole').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      return v ? sanitizeTaipowerCode(zone + v) : '';
    };
    $('q-pole').addEventListener('keydown', e => {
      if (e.key === 'Backspace' && !e.target.value && zone !== 'G') { setZone('G'); prev(); }
    });
    const buildAddr = () => [poleCode(), $('q-addr').value.trim()].filter(Boolean).join(' ');
    const prev = () => { $('q-prev').textContent = buildAddr() || '—'; };
    let addrAuto = true, lookT = null, lookSeq = 0;   // 地址欄還沒被手動改過 → 可以自動帶
    $('q-addr').addEventListener('input', () => { addrAuto = !$('q-addr').value.trim(); prev(); });
    $('q-pole').addEventListener('input', e => {
      let v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      // 開頭是字母，且後面接的是數字（或只有一個字母）→ 當作區碼
      const m = v.match(/^([A-Z])(?=\d|$)/);
      if (m && BASE_COORDS[m[1]]) { setZone(m[1]); v = v.slice(1); }
      if (e.target.value !== v) e.target.value = v;
      prev();
      clearTimeout(lookT);
      const code = poleCode();
      const t67 = code.length >= 9 ? taipowerToTWD67(code) : null;
      if (!t67) { $('q-geo').textContent = code ? '圖號未完整' : ''; return; }
      if (!addrAuto) { $('q-geo').textContent = ''; return; }
      lookT = setTimeout(async () => {
        const seq = ++lookSeq;
        const w = twd67ToWGS84(t67[0], t67[1]);
        $('q-geo').textContent = '查地址中…';
        const road = await fetchCleanAddress(w.lat, w.lng);
        if (seq !== lookSeq || !addrAuto) return;
        if (road) { $('q-addr').value = road; $('q-geo').textContent = '✔ 自動帶入（可改）'; }
        else $('q-geo').textContent = '查不到地址，請手動輸入';
        prev();
      }, 500);
    });
    // 時間：像訂飯店選日期 —— 點開始再點結束；或按住開始拖到結束放開
    const chipAt = (x, y) => { const el = document.elementFromPoint(x, y); const g = el && el.closest && el.closest('#gqq .hr'); return g ? +g.dataset.h : null; };
    let downH = null;
    const hoursBox = $('q-hours');
    hoursBox.addEventListener('pointerdown', e => {
      const h = chipAt(e.clientX, e.clientY); if (h === null) return;
      e.preventDefault();
      if (st.pend && h > st.s) { st.e = h; st.pend = false; downH = null; render(); return; }   // 第二下 = 結束
      if (h >= HOUR_TO) return;                     // 最後一顆只能當結束
      st.s = h; st.pend = true; downH = h; render();
    });
    hoursBox.addEventListener('pointermove', e => {
      if (downH === null) return;
      const h = chipAt(e.clientX, e.clientY);
      if (h !== null && h > downH) { st.e = h; st.pend = false; render(); }
      else if (h === downH) { st.pend = true; render(); }
    });
    const up = () => { downH = null; };
    hoursBox.addEventListener('pointerup', up);
    hoursBox.addEventListener('pointercancel', up);
    document.addEventListener('pointerup', up);

    // 地址 → 圖號
    async function addrToPole() {
      const addr = $('q-addr').value.trim();
      if (!addr) { $('q-geo').textContent = '先輸入地址'; return; }
      if (/地號/.test(addr)) { $('q-geo').textContent = '地號查不到，要門牌地址'; return; }
      $('q-geo').textContent = '查座標中…';
      const r = await geocodeAddressToLatLng(addr);
      if (!r) { $('q-geo').textContent = '✘ 查不到這個地址'; return; }
      const code = coordToPowerCode(r.lat, r.lng);
      if (!code) { $('q-geo').textContent = '✘ 超出圖號範圍'; return; }
      addrAuto = false;                       // 地址是手打的，不要被反查蓋掉
      setZone(code[0]); $('q-pole').value = code.slice(1);
      $('q-geo').innerHTML = r.approx ? '<span style="color:#c0392b">⚠ 只找到路名，圖號是約略位置</span>' : '✔ 門牌精準（仍請對照實際電桿）';
      prev();
    }
    $('q-a2p').onclick = e => { e.preventDefault(); addrToPole(); };
    // 圖號空著、地址打完離開欄位 → 自動反查
    $('q-addr').addEventListener('change', () => { if (!$('q-pole').value.trim() && $('q-addr').value.trim()) addrToPole(); });

    prev();

    /* ---------- 巨擎導航工單匯入 ---------- */
    function renderQueue() {
      const q = qLoad();
      const has = q && q.items && q.items.length;
      $('q-list').style.display = has ? '' : 'none';
      $('q-qclr').style.display = has ? '' : 'none';
      if (!has) { $('q-qinfo').textContent = ''; return; }
      const left = q.items.filter(i => !i.done).length;
      $('q-qinfo').textContent = `${q.date}　剩 ${left}/${q.items.length} 件`;
      $('q-list').innerHTML = q.items.map((i, k) =>
        `<div class="qi${k === q.cur ? ' cur' : ''}${i.done ? ' done' : ''}${i.warn ? ' warn' : ''}" data-q="${k}">${i.done ? '✔' : '○'} #${i.n} ${i.s !== undefined ? hh(i.s) + '-' + hh(i.e) : '--'} ${i.code || '📍'} ${i.addr}</div>`).join('');
      const cur = $('q-list').querySelector('.cur'); if (cur) cur.scrollIntoView({ block: 'nearest' });
    }
    function loadItem(k) {
      const q = qLoad(); if (!q || !q.items[k]) return;
      q.cur = k; qSave(q);
      const it = q.items[k];
      st.date = q.date; if (it.s !== undefined) { st.s = it.s; st.e = it.e; } st.pend = false;
      addrAuto = false;
      if (it.code) { setZone(it.code[0]); $('q-pole').value = it.code.slice(1); } else { setZone('G'); $('q-pole').value = ''; }
      $('q-addr').value = it.addr || '';
      $('q-geo').textContent = it.warn ? '⚠ 工單時間怪怪的，請確認' : '';
      render(); prev(); renderQueue();
      if (!it.code && it.addr) addrToPole();           // 地址導航的 → 反查圖號
      if (!MOBILE) $('q-no').focus();
    }
    function markDone() {
      const q = qLoad(); if (!q || !q.items[q.cur]) return;
      q.items[q.cur].done = true;
      const nx = q.items.findIndex(i => !i.done);
      q.cur = nx < 0 ? q.cur : nx;
      qSave(q); renderQueue();
    }
    async function importOrders() {
      let text = '';
      try { text = await navigator.clipboard.readText(); } catch (e) {}
      if (!/#\s*\d+\s*[|｜]/.test(text)) text = prompt('貼上巨擎導航的工單紀錄（整段）') || '';
      const q = parseOrders(text);
      if (!q.items.length) { $('q-msg').textContent = '✘ 看不懂這段工單格式'; return; }
      qSave(q); loadItem(0);
      $('q-msg').textContent = `已匯入 ${q.items.length} 件，從 #${q.items[0].n} 開始`;
    }
    $('q-imp').onclick = e => { e.preventDefault(); importOrders(); };
    $('q-qclr').onclick = e => { e.preventDefault(); if (confirm('清除工單清單？')) { GM_setValue(QKEY, 'null'); renderQueue(); } };
    $('q-list').addEventListener('click', e => { const r = e.target.closest('[data-q]'); if (r) loadItem(+r.dataset.q); });
    renderQueue();
    { const q = qLoad(); if (q && q.items && q.items.some(i => !i.done)) loadItem(q.items[q.cur] && !q.items[q.cur].done ? q.cur : q.items.findIndex(i => !i.done)); }

    async function go() {
      const no = $('q-no').value.trim();
      if (!no) { $('q-no').focus(); $('q-msg').textContent = '請輸入施工號碼'; return; }
      if (st.pend) { $('q-msg').textContent = '施工時間還沒點結束'; return; }
      const addr = buildAddr();
      $('q-go').disabled = true; $('q-msg').textContent = '填入中…';
      const log = [];
      try { await fill({ no, addr, area: st.area, date: st.date, s: st.s, e: st.e }, log); }
      catch (err) { log.push('錯誤:' + err.message); console.error(err); }
      const x = load(); x.area = st.area;
      if (st.date === roc(0)) x.next = st.e;
      save(x);
      markDone();
      $('q-go').disabled = false;
      $('q-msg').textContent = log.join(' ') + '　→ 檢查後按「存檔」';
    }
    $('q-go').onclick = go;
    p.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
      e.preventDefault();
      if (e.target.id === 'q-no') $('q-pole').focus(); else if (e.target.id === 'q-pole') $('q-addr').focus(); else go();
    });
    $('q-min').onclick = () => { p.classList.toggle('min'); if (MOBILE) placeMobile(); };
    $('q-cfg').onclick = openSettings;

    const hd = p.querySelector('.hd'); let dx, dy;
    if (!MOBILE) hd.onmousedown = e => {
      dx = e.clientX - p.offsetLeft; dy = e.clientY - p.offsetTop;
      document.onmousemove = m => { p.style.left = (m.clientX - dx) + 'px'; p.style.top = (m.clientY - dy) + 'px'; p.style.right = p.style.bottom = 'auto'; };
      document.onmouseup = () => { document.onmousemove = null; };
    };
    if (!MOBILE) $('q-no').focus();
  }


  /* ================= 設定視窗 ================= */
  function openSettings() {
    if (document.getElementById('gqs')) return;
    const c = loadCfg();
    const m = document.createElement('div'); m.id = 'gqs';
    m.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0006;display:flex;align-items:center;justify-content:center;font:14px "Microsoft JhengHei",sans-serif';
    if (MOBILE) { m.style.alignItems = 'flex-start'; m.style.overflow = 'auto'; }
    const row = (a = {}) => `<tr>
      <td><input data-k="name" value="${a.name || ''}" style="width:4em"></td>
      <td><input data-k="dept" value="${a.dept || ''}" style="width:4em"></td>
      <td><input data-k="insp" value="${a.insp || ''}" style="width:5.5em"></td>
      <td><input data-k="note" value="${a.note || ''}" style="width:5em"></td>
      <td><button class="del">✕</button></td></tr>`;
    const boxCss = MOBILE ? 'background:#fff;padding:0 12px 14px;width:370px;box-sizing:border-box;min-height:100%'
                          : 'background:#fff;border-radius:10px;padding:14px 16px;max-height:90vh;overflow:auto;min-width:420px';
    m.innerHTML = `<div class="gqs-box" style="${boxCss}">
      <div style="position:sticky;top:0;background:#fff;z-index:2;display:flex;justify-content:flex-end;gap:8px;padding:10px 0;border-bottom:1px solid #eee;margin-bottom:6px">
        <button id="s-cancel2" style="padding:6px 14px">取消</button>
        <button id="s-save2" style="background:#e67e22;color:#fff;border:0;padding:6px 18px;border-radius:4px;font-weight:bold">儲存</button>
      </div>
      <b style="font-size:16px">⚙ 巨擎快速報工設定</b>
      <div style="margin:10px 0 4px;color:#666">地區（部門別代號／檢驗員員工號／備註）</div>
      <table id="s-tb" style="border-collapse:collapse">
        <tr style="color:#666;font-size:12px"><td>名稱</td><td>部門別</td><td>檢驗員</td><td>備註</td><td></td></tr>
        ${c.areas.map(row).join('')}
      </table>
      <button id="s-add" style="margin-top:4px">＋新增地區</button>
      <div style="margin:12px 0 4px;color:#666">固定欄位</div>
      <div style="display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 8px;align-items:center" class="gqs-grid">
        承攬商代號<input id="s-ctr" value="${c.contractor}">
        工作班代號<input id="s-team" value="${c.team}">
        設備查核<input id="s-chk" value="${c.check}">
        工作內容<input id="s-cnt" value="${c.content}">
        時間條起<input id="s-hf" type="number" value="${c.hourFrom}">
        時間條迄<input id="s-ht" type="number" value="${c.hourTo}">
        點一下長度(分)<input id="s-cl" type="number" step="30" min="30" value="${c.clickLen || 60}">
        登入後自動開啟<label><input id="s-nav" type="checkbox" ${c.autoNav ? 'checked' : ''}> 工安查核作業→預定報工日誌維護→新增</label>
        登入帳號<input id="s-acct" value="${c.acct || ''}" autocomplete="off">
        登入密碼<input id="s-pwd" type="password" value="${dec(c.pwd)}" autocomplete="new-password">
        ${MOBILE ? '' : `憑證 PIN<input id="s-pin" type="password" value="${dec(c.pin)}" autocomplete="new-password" placeholder="一鍵登入時複製到剪貼簿">`}
        <span></span><span style="font-size:12px;color:#c0392b">帳密／PIN 只做編碼存在本機，不是加密；共用電腦別填。按「一鍵登入」才會使用</span>
      </div>
      <div style="margin-top:14px;display:flex;gap:8px;justify-content:space-between">
        <span><button id="s-exp">匯出設定</button> <button id="s-imp">匯入設定</button> <button id="s-rst">回預設</button></span>
        <span><button id="s-cancel">取消</button> <button id="s-save" style="background:#e67e22;color:#fff;border:0;padding:4px 14px;border-radius:4px">儲存</button></span>
      </div></div>`;
    document.body.appendChild(m);
    if (MOBILE) m.firstElementChild.style.zoom = vvK();
    const g = id => m.querySelector('#' + id);
    const tb = g('s-tb');
    tb.addEventListener('click', e => { if (e.target.classList.contains('del')) e.target.closest('tr').remove(); });
    g('s-add').onclick = () => tb.insertAdjacentHTML('beforeend', row());
    g('s-cancel').onclick = () => m.remove();
    g('s-cancel2').onclick = () => m.remove();
    m.querySelectorAll('.gqs-grid input:not([type=checkbox])').forEach(i => { i.style.width = '100%'; i.style.boxSizing = 'border-box'; });
    if (MOBILE) m.querySelectorAll('#s-tb input').forEach(i => { i.style.width = i.dataset.k === 'name' ? '3.2em' : i.dataset.k === 'note' ? '4.2em' : '4.6em'; });
    const collect = () => ({
      areas: [...tb.querySelectorAll('tr')].slice(1).map(tr => {
        const o = {}; tr.querySelectorAll('input').forEach(i => o[i.dataset.k] = i.value.trim()); return o;
      }).filter(a => a.name && a.dept),
      contractor: g('s-ctr').value.trim(), team: g('s-team').value.trim(),
      check: g('s-chk').value.trim(), content: g('s-cnt').value.trim(),
      hourFrom: Math.max(0, +g('s-hf').value || 8), hourTo: Math.min(24, +g('s-ht').value || 19), clickLen: Math.max(30, Math.round((+g('s-cl').value || 60) / 30) * 30),
      autoNav: g('s-nav').checked, pin: g('s-pin') ? enc(g('s-pin').value) : loadCfg().pin,
      acct: g('s-acct').value.trim(), pwd: enc(g('s-pwd').value),
    });
    const commit = o => {
      GM_setValue(CFG_KEY, JSON.stringify(o)); applyCfg(); m.remove(); document.getElementById('gqq')?.remove();
      if (/\/Login\//i.test(location.pathname) && o.acct) {   // 在登入頁存檔 → 馬上填進去
        const { acct, pwd } = findAcctPwd();
        if (acct) nativeSet(acct, o.acct);
        if (pwd && o.pwd) nativeSet(pwd, dec(o.pwd));
      }
    };
    g('s-save').onclick = () => {
      const o = collect();
      if (!o.areas.length) return alert('至少要有一個地區');
      if (o.hourTo <= o.hourFrom) return alert('時間條迄要大於起');
      commit(o);
    };
    g('s-save2').onclick = () => g('s-save').click();
    g('s-exp').onclick = () => { const o = collect(); delete o.pin; delete o.acct; delete o.pwd; navigator.clipboard.writeText(JSON.stringify(o)); alert('已複製到剪貼簿，可貼到其他電腦匯入'); };
    g('s-imp').onclick = () => {
      const t = prompt('貼上匯出的設定文字');
      if (!t) return;
      try { commit(Object.assign({}, CFG_DEFAULT, JSON.parse(t), { pin: loadCfg().pin, acct: loadCfg().acct, pwd: loadCfg().pwd })); } catch (e) { alert('格式錯誤'); }
    };
    g('s-rst').onclick = () => { if (confirm('恢復預設設定？')) commit(CFG_DEFAULT); };
  }

  /* ================= 登入／導覽 ================= */
  const NAV_KEY = 'ndcis_nav_v1';
  const nativeSet = (el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    ['input', 'change', 'keyup'].forEach(ev => el.dispatchEvent(new Event(ev, { bubbles: true })));
  };
  const shown = e => !!(e && e.offsetParent);
  const findByText = (re, root = document) => {
    const m = $q('button,input[type=button],input[type=submit],a,li,span,div,td', root)
      .filter(e => shown(e) && (e.tagName === 'INPUT' || e.children.length <= 2))
      .filter(e => re.test(norm(e.value || e.textContent)));
    return m.find(e => !m.some(o => o !== e && e.contains(o))) || null;   // 取最內層
  };

  // 登入頁：
  //  電腦：⚡一鍵登入（填帳密＋複製 PIN＋按承攬商登入）
  //  手機／電子郵件登入：自動填帳密；收到信後複製驗證碼 → 按「📋 貼上驗證碼並登入」
  //  都只在你按下時才送出，不會自己一直重登
  function findAcctPwd() {
    const pwd = $q('input[type=password]').find(shown);
    const texts = $q('input[type=text],input[type=email],input:not([type])').filter(shown);
    const acct = pwd ? texts.filter(t => t.compareDocumentPosition(pwd) & Node.DOCUMENT_POSITION_FOLLOWING).pop() : texts[0];
    return { acct, pwd };
  }
  function findCodeInput() {
    const ins = $q('input[type=text],input[type=tel],input[type=number],input[type=password],input:not([type])').filter(shown);
    const byAttr = ins.find(i => /驗證|otp|code|verif|captcha|chk/i.test([i.id, i.name, i.placeholder, i.title].join(' ')));
    if (byAttr) return byAttr;
    const lb = $q('td,th,label,span,div').find(e => e.children.length <= 2 && /驗證碼/.test(norm(e.textContent)) && norm(e.textContent).length <= 12);
    if (lb) {
      for (let el = lb, lv = 0; el && lv < 3; el = el.parentElement, lv++) {
        const i = el.querySelector && $q('input', el).find(x => shown(x) && x.type !== 'hidden' && x.type !== 'button' && x.type !== 'submit');
        if (i) return i;
        const nx = el.nextElementSibling && $q('input', el.nextElementSibling).find(shown);
        if (nx) return nx;
      }
    }
    const { acct, pwd } = findAcctPwd();
    return ins.filter(i => i !== acct && i !== pwd && !i.value).pop() || null;
  }
  function loginHelper() {
    if (!/\/Login\//i.test(location.pathname) || W.top !== W.self) return;
    if (!loginHelper.marked) { loginHelper.marked = true; GM_setValue(NAV_KEY, JSON.stringify({ t: Date.now(), step: 'tab' })); }
    if (document.getElementById('gql') || !document.body) return;
    const c0 = loadCfg();
    // 帳密自動帶入（只填、不送出）
    if (c0.acct) {
      const { acct, pwd } = findAcctPwd();
      if (acct && !acct.value) nativeSet(acct, c0.acct);
      if (pwd && !pwd.value && c0.pwd) nativeSet(pwd, dec(c0.pwd));
    }
    const b = document.createElement('div'); b.id = 'gql';
    b.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;text-align:right;font:15px "Microsoft JhengHei",sans-serif;max-width:92vw';
    if (MOBILE) { b.style.zoom = vvK(); b.style.right = '6px'; b.style.left = '6px'; }
    const big = 'padding:14px 18px;font-size:18px;border:0;border-radius:10px;box-shadow:0 4px 14px #0004;cursor:pointer;margin:3px';
    b.innerHTML = `<div id="gql-msg" style="background:#fffbe6;border:1px solid #e67e22;padding:6px 10px;border-radius:6px;margin-bottom:6px;display:none;text-align:left"></div>
      ${MOBILE ? '' : `<button id="gql-btn" style="${big};background:#e67e22;color:#fff">⚡ 一鍵登入 (Enter)</button>`}
      <button id="gql-code" style="${big};background:#2a7ab0;color:#fff">📋 貼上驗證碼並登入</button>
      <button id="gql-cfg" title="設定帳號／密碼／PIN" style="${big};background:#eee">⚙</button>`;
    document.body.appendChild(b);
    const msg = t => { const m = b.querySelector('#gql-msg'); m.style.display = ''; m.innerHTML = t; };
    let clearTimer = null, busy = false;
    const go = async () => {      // 憑證登入（電腦）
      if (busy) return; busy = true; setTimeout(() => busy = false, 5000);
      const c = loadCfg(), lines = [];
      if (c.acct) {
        const { acct, pwd } = findAcctPwd();
        if (acct) nativeSet(acct, c.acct);
        if (pwd && c.pwd) nativeSet(pwd, dec(c.pwd));
        lines.push(acct ? '✔ 帳號' : '✘ 找不到帳號欄', c.pwd ? (pwd ? '✔ 密碼' : '✘ 找不到密碼欄') : '密碼未設定');
        await sleep(200);
      }
      const pin = dec(c.pin);
      if (pin) {
        GM_setClipboard(pin, 'text');
        lines.push('✔ PIN 已複製 → 讀卡視窗按 <b>Ctrl+V</b> → <b>Enter</b>（60 秒後清除）');
        clearTimeout(clearTimer);
        clearTimer = setTimeout(() => GM_setClipboard(' ', 'text'), 60000);
      } else lines.push('PIN 未設定（⚙）');
      const btn = findByText(/^承攬商[-－]?(單一)?登入$/);
      if (btn) { GM_setValue(NAV_KEY, JSON.stringify({ t: Date.now(), step: 'tab' })); btn.click(); }
      else lines.push('✘ 找不到「承攬商登入」按鈕，請自己按');
      msg(lines.join('　'));
    };
    const pasteCode = async () => {   // 電子郵件驗證碼
      let text = '';
      try { text = await navigator.clipboard.readText(); } catch (e) {}
      // 信件格式：「…外網登入驗證碼為：399741」；整封複製或只複製數字都可以
      let m = (text || '').match(/驗證碼\D{0,6}(\d{4,8})/) || (text || '').match(/\b(\d{6})\b/) || (text || '').match(/(\d{4,8})/);
      if (!m) {
        const t = prompt('讀不到剪貼簿，請貼上驗證碼（或整段信件內容）') || '';
        m = t.match(/驗證碼\D{0,6}(\d{4,8})/) || t.match(/(\d{4,8})/);
      }
      if (!m) return msg('✘ 剪貼簿裡沒有驗證碼，先到信箱複製');
      const code = m[1];
      const c = loadCfg();
      if (c.acct) { const { acct, pwd } = findAcctPwd(); if (acct && !acct.value) nativeSet(acct, c.acct); if (pwd && !pwd.value && c.pwd) nativeSet(pwd, dec(c.pwd)); }
      const box = findCodeInput();
      if (!box) return msg(`驗證碼 ${code}：✘ 找不到驗證碼欄位，請自己貼上（截圖給我修）`);
      nativeSet(box, code);
      dbg('驗證碼欄', box);
      await sleep(250);
      const ok = $q('button,input[type=button],input[type=submit],a').filter(shown)
        .find(e => /^(登入|確認|確定|驗證|送出|登入系統)$/.test(norm(e.value || e.textContent)));
      GM_setValue(NAV_KEY, JSON.stringify({ t: Date.now(), step: 'tab' }));
      if (ok) { msg(`✔ 驗證碼 ${code} 已填入，登入中…`); ok.click(); }
      else msg(`✔ 驗證碼 ${code} 已填入，請按頁面上的登入`);
    };
    if (!MOBILE) b.querySelector('#gql-btn').onclick = go;
    b.querySelector('#gql-code').onclick = pasteCode;
    b.querySelector('#gql-cfg').onclick = openSettings;
    if (!MOBILE) document.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !document.getElementById('gqs') && !document.querySelector('input[type=password]:focus')) { e.preventDefault(); go(); }
    });
    dbg('登入頁按鈕已建立');
  }

  /* ================= 登入後自動導覽：工安查核作業 → 預定報工日誌維護 → 新增 ================= */
  function navButton() {
    if (W.top !== W.self || /\/Login\//i.test(location.pathname) || document.getElementById('gqn')) return;
    if (!findByText(/^工安查核作業$/)) return;
    const b = document.createElement('button'); b.id = 'gqn';
    b.textContent = '⚡ 開報工';
    b.title = '工安查核作業 → 預定報工日誌維護 → 新增';
    b.style.cssText = 'position:fixed;left:50%;top:6px;transform:translateX(-50%);z-index:99999;padding:6px 16px;font-size:15px;background:#e67e22;color:#fff;border:0;border-radius:8px;box-shadow:0 2px 8px #0004;cursor:pointer';
    if (MOBILE) { const k = vvK(); b.style.fontSize = (16 * k) + 'px'; b.style.padding = `${8 * k}px ${20 * k}px`; b.style.borderRadius = (10 * k) + 'px'; }
    b.onclick = () => { GM_setValue(NAV_KEY, JSON.stringify({ t: Date.now(), step: 'tab' })); dbg('手動開報工'); };
    document.body.appendChild(b);
  }

  async function autoNav() {
    if (/\/Login\//i.test(location.pathname)) return;
    let nav; try { nav = JSON.parse(GM_getValue(NAV_KEY, '{}')); } catch (e) { return; }
    if (!nav.step || nav.step === 'done') return;
    if (Date.now() - nav.t > 180000) { GM_setValue(NAV_KEY, '{}'); return; }   // 逾時放棄
    if (!CFG.autoNav) { GM_setValue(NAV_KEY, '{}'); return; }
    if (autoNav.last !== nav.step) { autoNav.last = nav.step; dbg('nav 等待步驟', nav.step, location.pathname); }
    const setStep = st => GM_setValue(NAV_KEY, JSON.stringify({ t: Date.now(), step: st }));
    const clickIt = el => {
      const t = el.closest('a,button') || el.querySelector('a,button,input[type=button],input[type=submit]') || el;
      dbg('click', t);
      t.click();
    };
    if (nav.step === 'tab') {
      const el = findByText(/^工安查核作業$/);
      if (el) { dbg('nav: 工安查核作業'); setStep('menu'); clickIt(el); }
    } else if (nav.step === 'menu') {
      const el = findByText(/^預定報工日誌維護/);
      if (el) { dbg('nav: 預定報工日誌維護'); setStep('add'); clickIt(el); }
    } else if (nav.step === 'add') {
      if (/SAFE_050010/i.test(location.pathname) && !/Edit/i.test(location.pathname)) {
        const el = findByText(/^新增$/);
        if (el) { dbg('nav: 新增'); setStep('done'); clickIt(el); }
      }
    }
  }

  /* ================= 手機版：面板貼齊可視範圍（台電頁是桌機版面縮小顯示） ================= */
  const MOBILE = matchMedia('(pointer:coarse)').matches && !matchMedia('(pointer:fine)').matches;
  const vvK = () => { const vv = window.visualViewport; return vv ? vv.width / 390 : 1; };
  function placeMobile() {
    const p = document.getElementById('gqq'), vv = window.visualViewport;
    if (!p || !vv) return;
    const k = vv.width / 390;
    p.style.transform = `scale(${k})`;
    const bd = p.querySelector('.bd'); if (bd) bd.style.maxHeight = Math.round(vv.height / k * 0.72) + 'px';
    p.style.left = vv.pageLeft + 'px';
    p.style.top = (vv.pageTop + vv.height - p.offsetHeight * k) + 'px';
  }
  if (MOBILE && window.visualViewport) {
    const raf = () => requestAnimationFrame(placeMobile);
    window.visualViewport.addEventListener('resize', raf);
    window.visualViewport.addEventListener('scroll', raf);
    window.addEventListener('scroll', raf);
    setInterval(placeMobile, 500);
  }

  /* ================= 巨擎導航「送去報工」：網址 #gq=… 帶工單過來 ================= */
  function toast(t) {
    const d = document.createElement('div');
    d.textContent = t;
    const k = MOBILE ? vvK() : 1;
    d.style.cssText = `position:fixed;left:50%;top:${20 * k}px;transform:translateX(-50%);z-index:2147483647;background:#2a7ab0;color:#fff;padding:${10 * k}px ${18 * k}px;border-radius:${10 * k}px;font:${16 * k}px "Microsoft JhengHei",sans-serif;box-shadow:0 4px 14px #0004`;
    (document.body || document.documentElement).appendChild(d);
    setTimeout(() => d.remove(), 5000);
  }
  function importFromHash() {
    const m = location.hash.match(/[#&]gq=([^&]+)/);
    if (!m) return;
    try {
      let b = m[1].replace(/-/g, '+').replace(/_/g, '/'); while (b.length % 4) b += '=';
      const q = parseOrders(decodeURIComponent(escape(atob(b))));
      if (q.items.length) {
        qSave(q);
        GM_setValue(NAV_KEY, JSON.stringify({ t: Date.now(), step: 'tab' }));   // 登入後／已登入 → 自動開到報工新增
        setTimeout(() => toast(`已收到巨擎導航 ${q.items.length} 件工單（${q.date}）`), 600);
      }
    } catch (e) { dbg('#gq 解析失敗', e); }
    history.replaceState(null, '', location.pathname + location.search);
  }
  if (W.top === W.self) importFromHash();

  /* ================= 主迴圈 ================= */
  function findFormCtx() {
    const walk = win => {
      try {
        const d = win.document;
        if (d.getElementById('ConsNo') && d.getElementById('CtorClassCode') && d.getElementById('PredConsStTime')) return { d, win };
        for (let i = 0; i < win.frames.length; i++) { const r = walk(win.frames[i]); if (r) return r; }
      } catch (e) {}
      return null;
    };
    return walk(W);
  }
  let lastFormDoc = null;
  setInterval(() => {
    if (W.top === W.self) {                       // 面板一律建在最外層頁面，表單在哪個 iframe 都能填
      const ctx = findFormCtx();
      const el = document.getElementById('gqq');
      if (ctx) {
        FD = ctx.d; FWIN = ctx.win;
        if (el && ctx.d !== lastFormDoc) el.remove();          // 換了一張新表單 → 重建（自動帶下一筆）
        if (!document.getElementById('gqq')) { lastFormDoc = ctx.d; build(); if (MOBILE) placeMobile(); }
      } else if (el) { el.remove(); lastFormDoc = null; }
    }
    loginHelper();
    navButton();
    autoNav();
  }, 800);
})();
