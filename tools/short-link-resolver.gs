// 巨擎導航：Google 地圖短網址展開 + 派工圖片文字辨識（v4）
// 文字辨識要先開服務：左邊「服務」旁的 ＋ → 選 Drive API → 新增（版本用預設即可）
// 部署：Apps Script → 部署 → 管理部署作業 → 編輯(鉛筆) → 版本選「新版本」→ 部署（網址不變）
// 執行身分：我；存取權：所有人
//
// 流程：
// 1. 跟著 maps.app.goo.gl 轉址，網址裡有座標（@lat,lng / !3d!4d / q=lat,lng）就直接用
// 2. 手機 App 分享的新格式只有「地點名稱 + ftid」沒有座標 → 用名稱去 Google 地圖搜尋端點查座標
// 3. 長按丟圖釘分享的格式是度分秒（24°10'45.7"N 120°33'58.3"E）→ 直接換算

function doGet(e) {
  var u = String((e && e.parameter && e.parameter.u) || '').trim();
  if (!/^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\//.test(u)) return out_({ ok: false, err: '只接受 Google 地圖短網址' });
  var url = u;
  try {
    for (var i = 0; i < 8; i++) {
      var r = UrlFetchApp.fetch(url, { followRedirects: false, muteHttpExceptions: true, headers: { 'Accept-Language': 'zh-TW' } });
      var h = r.getHeaders(), loc = h['Location'] || h['location'];
      if (!loc) break;
      url = loc.indexOf('http') === 0 ? loc : 'https://www.google.com' + loc;
      if (/\/maps\//.test(url) && !/consent\./.test(url)) break;
    }
    var ll = fromUrl_(url);
    var name = placeName_(url);
    var ftid = (url.match(/0x[0-9a-f]+:0x[0-9a-f]+/i) || [''])[0];
    if (!ll && name) ll = dms_(name);
    if (!ll && (name || ftid)) ll = search_(name || ftid, ftid);
    var o = { ok: true, url: url, name: name };
    if (ll) { o.lat = ll[0]; o.lng = ll[1]; }
    return out_(o);
  } catch (err) { return out_({ ok: false, url: url, err: String(err) }); }
}

function fromUrl_(s) {
  var m = s.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || s.match(/[?&](?:q|ll|query|destination|daddr)=(-?\d+\.\d+)(?:,|%2C)\+?(-?\d+\.\d+)/) || s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || s.match(/\/maps\/(?:place|search)\/(-?\d+\.\d+)(?:,|%2C)\+?(-?\d+\.\d+)/);
  return m ? [parseFloat(m[1]), parseFloat(m[2])] : null;
}

function placeName_(s) {
  var m = s.match(/\/maps\/(?:place|search)\/([^\/?]+)/), q = s.match(/[?&](?:q|query)=([^&]+)/);
  var raw = m ? m[1] : (q ? q[1] : '');
  if (!raw) return '';
  try { raw = decodeURIComponent(raw.replace(/\+/g, ' ')); } catch (x) {}
  return raw.trim();
}

// 24°10'45.7"N 120°33'58.3"E
function dms_(s) {
  var m = s.match(/(\d+)°(\d+)'([\d.]+)"?\s*([NS])[\s,]*(\d+)°(\d+)'([\d.]+)"?\s*([EW])/);
  if (!m) return null;
  var lat = +m[1] + m[2] / 60 + m[3] / 3600, lng = +m[5] + m[6] / 60 + m[7] / 3600;
  if (m[4] === 'S') lat = -lat; if (m[8] === 'W') lng = -lng;
  return [Math.round(lat * 1e7) / 1e7, Math.round(lng * 1e7) / 1e7];
}

// Google 地圖自己的搜尋端點：回傳 )]}' 開頭的 JSON，座標是 [null,null,lat,lng]
function search_(q, ftid) {
  var r = UrlFetchApp.fetch('https://www.google.com/search?tbm=map&hl=zh-TW&gl=tw&q=' + encodeURIComponent(q), { muteHttpExceptions: true, headers: { 'Accept-Language': 'zh-TW' } });
  var s = r.getContentText();
  var start = ftid ? s.indexOf(ftid) : -1;            // 有 ftid 就取它後面第一組座標，避免抓到別家
  var re = /\[null,null,(-?\d{1,2}\.\d{4,}),(-?\d{1,3}\.\d{4,})\]/g, m;
  if (start > 0) { re.lastIndex = start; m = re.exec(s); }
  if (!m) { re.lastIndex = 0; m = re.exec(s); }
  return m ? [parseFloat(m[1]), parseFloat(m[2])] : null;
}

// 文字辨識：圖片丟進雲端硬碟轉成 Google 文件（雲端硬碟內建 OCR），讀出文字後丟垃圾桶
function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!body.ocr) return out_({ ok: false, err: '沒有圖片' });
    var blob = Utilities.newBlob(Utilities.base64Decode(body.ocr), 'image/jpeg', 'gq-ocr.jpg');
    var id = mk_(blob, 'zh') || mk_(blob, null);    // 先指定中文；不接受就不指定語言（雲端硬碟會自動判斷）
    var text = '';
    try { text = DocumentApp.openById(id).getBody().getText(); }
    finally { try { DriveApp.getFileById(id).setTrashed(true); } catch (x) {} }
    return out_({ ok: true, text: text });
  } catch (err) { return out_({ ok: false, err: String(err) }); }
}

function mk_(blob, lang) {
  try {
    if (typeof Drive.Files.create === 'function') {   // Drive API v3（預設）
      var opt3 = lang ? { ocrLanguage: lang } : {};
      return Drive.Files.create({ name: 'gq-ocr', mimeType: 'application/vnd.google-apps.document' }, blob, opt3).id;
    }
    var opt2 = { ocr: true }; if (lang) opt2.ocrLanguage = lang;   // Drive API v2
    return Drive.Files.insert({ title: 'gq-ocr', mimeType: 'image/jpeg' }, blob, opt2).id;
  } catch (e) { if (!lang) throw e; return null; }
}

// 在編輯器手動執行一次，讓 Google 跳出授權視窗（雲端硬碟、文件）
function 授權() {
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  DriveApp.getRootFolder();
  DocumentApp.getActiveDocument;
}

function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
