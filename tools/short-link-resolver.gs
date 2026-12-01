// 巨擎導航：Google 地圖短網址展開服務（Google Apps Script）
// 部署方式：script.google.com → 新專案 → 貼上本檔 → 部署 → 網頁應用程式（執行身分：我／存取權：所有人）
// 呼叫：<網頁應用程式網址>?u=https://maps.app.goo.gl/xxxx
// 回傳：{ ok, url: 展開後的長網址, hint: 頁面裡找到的座標字串 }
function doGet(e) {
  var u = String((e && e.parameter && e.parameter.u) || '').trim();
  if (!/^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\//.test(u)) return out_({ ok: false, err: '只接受 Google 地圖短網址' });
  var url = u, hint = '';
  try {
    for (var i = 0; i < 8; i++) {                       // 一步一步跟著轉址，拿到帶座標的長網址就停
      var r = UrlFetchApp.fetch(url, { followRedirects: false, muteHttpExceptions: true, headers: { 'Accept-Language': 'zh-TW' } });
      var h = r.getHeaders(), loc = h['Location'] || h['location'];
      if (!loc) {                                       // 不再轉址：從頁面內容找座標
        var body = r.getContentText();
        var m = body.match(/@(-?\d{1,2}\.\d{4,}),(-?\d{2,3}\.\d{4,})/) || body.match(/center=(-?\d{1,2}\.\d{4,})%2C(-?\d{2,3}\.\d{4,})/) || body.match(/!3d(-?\d{1,2}\.\d{4,})!4d(-?\d{2,3}\.\d{4,})/);
        if (m) hint = m[1] + ',' + m[2];
        break;
      }
      url = loc.indexOf('http') === 0 ? loc : 'https://www.google.com' + loc;
      if (/@-?\d+\.\d+,-?\d+\.\d+|[?&](q|ll|query)=-?\d+\.\d+(,|%2C)|!3d-?\d/.test(url)) break;
    }
    return out_({ ok: true, url: url, hint: hint });
  } catch (err) {
    return out_({ ok: false, url: url, err: String(err) });
  }
}
function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
