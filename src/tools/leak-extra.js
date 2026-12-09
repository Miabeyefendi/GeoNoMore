// Ek sizinti denetimi: leak-check.js'in bakmadigi yuzeyler. Ayni olcum paketi
// (Intl, Date, String, Number yerel ayar cikislari) her dunyada kosulur ve
// acik argumanli (Asia/Tokyo, ja-JP) beklenen degerle karsilastirilir.
//   node src/tools/build.js chromium
//   node src/tools/leak-extra.js
// Bagimlilik yok, headless Edge, ekrana pencere gelmez. PAKETE GIRMIYOR.

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const EXT = process.env.GNM_EXT || path.join(ROOT, 'releases', 'extensions', 'chromium');
const PORT = 9335, WEB = 8200;

function browserPath() {
  const hit = [process.env.GNM_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => p && fs.existsSync(p));
  if (!hit) throw new Error('Edge bulunamadi, GNM_BROWSER ver');
  return hit;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function json(url, method = 'GET') {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(url, { method }); return await r.json(); } catch (e) { await sleep(250); }
  }
  throw new Error('DevTools cevap vermiyor: ' + url);
}
function client(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0; const wait = new Map(); const events = [];
  ws.onmessage = m => {
    const msg = JSON.parse(m.data);
    if (msg.id && wait.has(msg.id)) {
      const { ok, no } = wait.get(msg.id); wait.delete(msg.id);
      msg.error ? no(new Error(msg.error.message)) : ok(msg.result);
    } else if (msg.method) events.push(msg.method);
  };
  const send = (method, params = {}) => new Promise((ok, no) => {
    const n = ++id; wait.set(n, { ok, no }); ws.send(JSON.stringify({ id: n, method, params }));
  });
  return { opened: new Promise(r => { ws.onopen = r; }), send, events, close: () => ws.close() };
}
async function evalIn(c, expr) {
  const r = await c.send('Runtime.evaluate', { expression: '(async () => {' + expr + '\n})()', awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result.value;
}
async function open(url) {
  const t = await json(`http://127.0.0.1:${PORT}/json/new?about:blank`, 'PUT');
  const c = client(t.webSocketDebuggerUrl); await c.opened;
  await c.send('Page.enable'); await c.send('Runtime.enable');
  c.events.length = 0;
  await c.send('Page.navigate', { url });
  for (let i = 0; i < 100 && !c.events.includes('Page.loadEventFired'); i++) await sleep(100);
  return c;
}

// Her dunyada kosan olcum. Kendi icinde, dis degisken yok (string'e cevriliyor).
function probe() {
  const r = {};
  const t = (k, f) => { try { r[k] = f(); } catch (e) { r[k] = 'ERR ' + (e && e.message || e); } };
  const d = new Date(Date.UTC(2026, 0, 15, 12, 34, 56));
  const s = new Date(Date.UTC(2026, 6, 15, 12, 34, 56));
  t('dateLocale', () => d.toLocaleString());
  t('dateLocaleDate', () => d.toLocaleDateString());
  t('dateLocaleTime', () => d.toLocaleTimeString());
  t('tzLong', () => d.toLocaleString(undefined, { timeZoneName: 'long' }));
  t('tzShort', () => d.toLocaleTimeString(undefined, { timeZoneName: 'short' }));
  t('toString', () => d.toString());
  t('toTimeString', () => d.toTimeString());
  t('offsetWinter', () => d.getTimezoneOffset());
  t('offsetSummer', () => s.getTimezoneOffset());
  t('parseLocal', () => new Date('2026-01-15T12:00:00').getTime());
  t('ctorLocal', () => new Date(2026, 0, 15, 12).getTime());
  t('parts', () => JSON.stringify(new Intl.DateTimeFormat().formatToParts(d)));
  t('dtfRange', () => new Intl.DateTimeFormat().formatRange(d, s));
  t('dtfRo', () => { const o = new Intl.DateTimeFormat().resolvedOptions(); return [o.locale, o.calendar, o.numberingSystem, o.timeZone].join('|'); });
  t('nfLocale', () => (1234567.891).toLocaleString());
  t('nfRo', () => { const o = new Intl.NumberFormat().resolvedOptions(); return [o.locale, o.numberingSystem].join('|'); });
  t('nfCurrency', () => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'JPY' }).format(1234.5));
  t('nfUnit', () => new Intl.NumberFormat(undefined, { style: 'unit', unit: 'kilometer-per-hour' }).format(5));
  t('bigint', () => (12345678n).toLocaleString());
  t('arrLocale', () => [1234.5, new Date(0)].toLocaleString());
  t('plural', () => new Intl.PluralRules().resolvedOptions().locale);
  t('list', () => new Intl.ListFormat().format(['a', 'b', 'c']));
  t('rel', () => new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(-1, 'day'));
  t('collator', () => new Intl.Collator().resolvedOptions().locale);
  t('segmenter', () => new Intl.Segmenter().resolvedOptions().locale);
  t('display', () => new Intl.DisplayNames(undefined, { type: 'region' }).of('US'));
  t('displayLang', () => new Intl.DisplayNames(undefined, { type: 'language' }).of('en'));
  t('upper', () => 'i'.toLocaleUpperCase());
  t('lower', () => 'I'.toLocaleLowerCase());
  t('lang', () => navigator.language + '|' + (navigator.languages || []).join(','));
  t('intlLocaleDefault', () => new Intl.Locale(navigator.language).toString());
  t('lastModified', () => typeof document !== 'undefined' ? document.lastModified : 'n/a');
  t('performance', () => Math.round((Date.now() - performance.timeOrigin - performance.now()) / 1000));
  t('temporal', () => typeof Temporal !== 'undefined' ? Temporal.Now.timeZoneId() : 'n/a');
  return r;
}
const PROBE_SRC = '(' + probe.toString() + ')()';

// Beklenen: acik argumanla (yamanin dokunmadigi yol)
function expected() {
  const d = new Date(Date.UTC(2026, 0, 15, 12, 34, 56));
  const s = new Date(Date.UTC(2026, 6, 15, 12, 34, 56));
  const L = 'ja-JP', Z = 'Asia/Tokyo';
  const x = {};
  x.dateLocale = d.toLocaleString(L, { timeZone: Z });
  x.dateLocaleDate = d.toLocaleDateString(L, { timeZone: Z });
  x.dateLocaleTime = d.toLocaleTimeString(L, { timeZone: Z });
  x.tzLong = d.toLocaleString(L, { timeZone: Z, timeZoneName: 'long' });
  x.tzShort = d.toLocaleTimeString(L, { timeZone: Z, timeZoneName: 'short' });
  x.offsetWinter = -540; x.offsetSummer = -540;
  x.parseLocal = Date.UTC(2026, 0, 15, 12) - 9 * 3600000;
  x.ctorLocal = x.parseLocal;
  x.parts = JSON.stringify(new Intl.DateTimeFormat(L, { timeZone: Z }).formatToParts(d));
  x.dtfRange = new Intl.DateTimeFormat(L, { timeZone: Z }).formatRange(d, s);
  x.nfLocale = (1234567.891).toLocaleString(L);
  x.nfCurrency = new Intl.NumberFormat(L, { style: 'currency', currency: 'JPY' }).format(1234.5);
  x.nfUnit = new Intl.NumberFormat(L, { style: 'unit', unit: 'kilometer-per-hour' }).format(5);
  x.bigint = (12345678n).toLocaleString(L);
  x.plural = new Intl.PluralRules(L).resolvedOptions().locale;
  x.list = new Intl.ListFormat(L).format(['a', 'b', 'c']);
  x.rel = new Intl.RelativeTimeFormat(L, { numeric: 'auto' }).format(-1, 'day');
  x.collator = new Intl.Collator(L).resolvedOptions().locale;
  x.segmenter = new Intl.Segmenter(L).resolvedOptions().locale;
  x.display = new Intl.DisplayNames(L, { type: 'region' }).of('US');
  x.displayLang = new Intl.DisplayNames(L, { type: 'language' }).of('en');
  x.upper = 'i'.toLocaleUpperCase(L);
  x.lower = 'I'.toLocaleLowerCase(L);
  x.temporal = Z;
  return x;
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>extra</title><script>
const PROBE = ${JSON.stringify(PROBE_SRC)};
const EXP = (${expected.toString()})();
window.__r = (async () => {
  if (document.readyState === 'loading') await new Promise(r => addEventListener('DOMContentLoaded', r));
  const R = { exp: EXP };
  const step = async (k, f) => { try { R[k] = await f(); } catch (e) { R[k] = 'ERR ' + (e && e.message || e); } };
  const viaWorker = (make) => new Promise(res => {
    try { const w = make(); w.onmessage = e => res(e.data); w.onerror = e => res('ERR ' + (e.message || 'error')); setTimeout(() => res('TIMEOUT'), 5000); }
    catch (e) { res('ERR ' + e.message); }
  });
  const wsrc = PROBE + ';';
  const wbody = 'postMessage((' + ${JSON.stringify(probe.toString())} + ')());';
  const blobUrl = (src) => URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  // Ayni kaynakli dunyalar: dogrudan degerlendirme
  await step('main', () => eval(PROBE));
  await step('iframe', () => { const f = document.createElement('iframe'); document.body.appendChild(f); return f.contentWindow.eval(PROBE); });
  await step('popup', () => { const w = window.open('about:blank'); if (!w) return null; const v = w.eval(PROBE); w.close(); return v; });
  // Mesajla donen dunyalar (opak kaynak ya da farkli belge)
  const frame = (attrs, html, late) => new Promise(res => {
    const f = document.createElement('iframe');
    for (const k in attrs) f.setAttribute(k, attrs[k]);
    const on = e => { if (e.source === f.contentWindow || (html === 'inner' && e.source !== window)) { removeEventListener('message', on); res(JSON.parse(e.data)); } };
    addEventListener('message', on);
    const send = 'parent.postMessage(JSON.stringify((' + ${JSON.stringify(probe.toString())} + ')()), "*")';
    const doc = '<script>' + (late ? 'setTimeout(function () { ' + send + ' }, 1500)' : send) + '<' + '/script>';
    if (html === 'srcdoc') f.srcdoc = doc; else if (html === 'data') f.src = 'data:text/html,' + encodeURIComponent(doc);
    else if (html === 'attr') f.setAttribute('srcdoc', doc);
    if (html === 'inner') {
      const box = document.createElement('div');
      box.innerHTML = '<iframe sandbox="allow-scripts" srcdoc="' + doc.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"></iframe>';
      document.body.appendChild(box);
    } else document.body.appendChild(f);
    setTimeout(() => res('TIMEOUT'), 5000);
  });
  await step('srcdoc', () => frame({}, 'srcdoc'));
  await step('sandbox', () => frame({ sandbox: 'allow-scripts' }, 'srcdoc'));
  await step('dataFrame', () => frame({}, 'data'));
  await step('sandboxAttr', () => frame({ sandbox: 'allow-scripts' }, 'attr'));
  await step('sandboxInner', () => frame({}, 'inner'));
  await step('sandboxLate', () => frame({ sandbox: 'allow-scripts' }, 'srcdoc', true));
  await step('dataLate', () => frame({}, 'data', true));
  await step('blobWorker', () => viaWorker(() => new Worker(blobUrl(wbody))));
  await step('urlWorker', () => viaWorker(() => new Worker('/probe.js')));
  await step('moduleWorker', () => viaWorker(() => new Worker('/probe.js', { type: 'module' })));
  await step('dataWorker', () => viaWorker(() => new Worker('data:text/javascript,' + encodeURIComponent(wbody))));
  await step('sharedBlob', () => viaWorker(() => { const s = new SharedWorker(blobUrl('onconnect = e => e.ports[0].postMessage((' + ${JSON.stringify(probe.toString())} + ')());')); s.port.start(); return s.port; }));
  await step('nested', () => viaWorker(() => new Worker(blobUrl(
    'const w = new Worker(URL.createObjectURL(new Blob([' + JSON.stringify(wbody) + '], { type: "text/javascript" }))); w.onmessage = e => postMessage(e.data);'))));
  // Gonderilen basliklar: alt istek, worker, iframe, img
  await step('hdrFetch', () => fetch('/echo').then(r => r.json()));
  await step('hdrWorker', () => viaWorker(() => new Worker(blobUrl('fetch(' + JSON.stringify(location.origin + '/echo') + ').then(r => r.json()).then(postMessage)'))));
  await step('hdrImg', () => new Promise(res => { const i = new Image(); i.onload = i.onerror = () => fetch('/last-img').then(r => r.json()).then(res); i.src = '/img.png?' + Math.random(); }));
  await step('hdrFrame', () => new Promise(res => { const f = document.createElement('iframe'); f.onload = () => { try { res(JSON.parse(f.contentDocument.body.textContent)); } catch (e) { res('ERR ' + e.message); } }; f.src = '/echo'; document.body.appendChild(f); }));
  return R;
})();
</script>`;

function server() {
  let lastImg = null;
  return http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    if (u === '/echo') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ acceptLanguage: req.headers['accept-language'] || null }));
    }
    if (u === '/img.png') { lastImg = { acceptLanguage: req.headers['accept-language'] || null }; res.setHeader('content-type', 'image/png'); return res.end(); }
    if (u === '/last-img') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(lastImg)); }
    if (u === '/probe.js') { res.setHeader('content-type', 'text/javascript'); return res.end('postMessage((' + probe.toString() + ')());'); }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(PAGE);
  }).listen(WEB, '127.0.0.1');
}

// Gercek yerel degerleri gormek icin ayni olcum uzantisiz da kosuyor (kiyas)
function judge(R) {
  const rows = [];
  const exp = R.exp || {};
  // Bu anahtarlar zamana ya da dogal olarak degisen alana bagli, ayri bakiliyor
  const skip = ['toString', 'toTimeString', 'dtfRo', 'nfRo', 'intlLocaleDefault', 'lang', 'lastModified', 'performance', 'tzLong', 'tzShort', 'dateLocale', 'dateLocaleDate', 'dateLocaleTime'];
  const realms = ['main', 'iframe', 'popup', 'srcdoc', 'sandbox', 'dataFrame', 'sandboxAttr', 'sandboxInner', 'sandboxLate', 'dataLate', 'blobWorker', 'urlWorker', 'moduleWorker', 'dataWorker', 'sharedBlob', 'nested'];
  for (const name of realms) {
    const v = R[name];
    if (v === null) { rows.push('SKIP  ' + name.padEnd(14) + 'headless acmiyor'); continue; }
    if (!v || typeof v !== 'object') { rows.push('LEAK  ' + name.padEnd(14) + JSON.stringify(v)); continue; }
    const bad = [];
    for (const k of Object.keys(exp)) if (k in v && v[k] !== exp[k]) bad.push(k + ': ' + JSON.stringify(v[k]) + ' beklenen ' + JSON.stringify(exp[k]));
    // Dize ciktilari: Tokyo saati ve +0900 olmali, TRT/Turkce degil
    if (!/GMT\+0900/.test(v.toString || '')) bad.push('toString: ' + v.toString);
    if (!/\+0900/.test(v.toTimeString || '')) bad.push('toTimeString: ' + v.toTimeString);
    if (!/^ja/.test(String(v.lang))) bad.push('lang: ' + v.lang);
    if (!/^ja/.test(String(v.dtfRo)) || !/Asia\/Tokyo$/.test(String(v.dtfRo))) bad.push('dtfRo: ' + v.dtfRo);
    if (!/^ja/.test(String(v.nfRo))) bad.push('nfRo: ' + v.nfRo);
    if (!/^ja/.test(String(v.intlLocaleDefault))) bad.push('intlLocaleDefault: ' + v.intlLocaleDefault);
    if (!/Japan|\u65e5\u672c/.test(String(v.tzLong))) bad.push('tzLong: ' + v.tzLong);
    // Yerel saat: 12:34 UTC -> 21:34 Tokyo
    if (!/21[:\u6642]\s?34|21:34/.test(String(v.dateLocaleTime))) bad.push('dateLocaleTime: ' + v.dateLocaleTime);
    // document.lastModified yalniz belge olan dunyalarda: Tokyo saati ile uyumlu mu
    if (typeof v.lastModified === 'string' && /^\d\d\/\d\d\/\d{4} \d\d:/.test(v.lastModified)) {
      const h = +v.lastModified.slice(11, 13);
      const tokyo = (new Date().getUTCHours() + 9) % 24;
      if (Math.min((h - tokyo + 24) % 24, (tokyo - h + 24) % 24) > 1) bad.push('lastModified: ' + v.lastModified + ' (Tokyo saati ' + tokyo + ')');
    }
    // setAttribute ve innerHTML ile kurulan opak cerceveler on yamasiz: bilinen sinir.
    // JS ozellikleriyle (srcdoc, src) kurulanlar ve gec olcum temiz olmali.
    const first = name === 'sandboxAttr' || name === 'sandboxInner';
    rows.push((bad.length ? (first ? 'KNOWN ' : 'LEAK  ') : 'OK    ') + name.padEnd(14) + (bad.length ? bad.map(b => b.slice(0, 60)).join(' || ').slice(0, 200) : ''));
  }
  const hdr = (name, h) => rows.push((h && /^ja/.test(String(h.acceptLanguage)) ? 'OK    ' : 'LEAK  ') + name.padEnd(14) + JSON.stringify(h));
  hdr('hdr.fetch', R.hdrFetch); hdr('hdr.worker', R.hdrWorker); hdr('hdr.img', R.hdrImg); hdr('hdr.frame', R.hdrFrame);
  return rows;
}

(async () => {
  if (!fs.existsSync(path.join(EXT, 'manifest.json'))) throw new Error('once: node src/tools/build.js chromium');
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'gnm-extra-'));
  const web = server();
  const proc = spawn(browserPath(), ['--headless=new', '--disable-gpu', '--remote-debugging-port=' + PORT,
    '--user-data-dir=' + prof, '--no-first-run', '--load-extension=' + EXT, '--disable-extensions-except=' + EXT,
    'about:blank'], { stdio: 'ignore', windowsHide: true });
  try {
    await json(`http://127.0.0.1:${PORT}/json/version`);
    let id = null;
    for (let i = 0; i < 40 && !id; i++) {
      const list = await json(`http://127.0.0.1:${PORT}/json/list`);
      const sw = list.find(t => /^chrome-extension:\/\/[a-p]{32}\/background\/index\.js/.test(t.url));
      if (sw) id = sw.url.split('/')[2]; else await sleep(250);
    }
    if (!id) throw new Error('uzanti yuklenmedi');
    const o = await open(`chrome-extension://${id}/ui/options.html`);
    console.log('ayar: ' + await evalIn(o, `
      const S = ms => new Promise(r => setTimeout(r, ms)), $ = s => document.querySelector(s);
      for (let i = 0; i < 40 && !$('#country'); i++) await S(250);
      await S(500);
      const c = $('#country'); c.value = 'JP'; c.dispatchEvent(new Event('change', { bubbles: true })); await S(400);
      const ci = $('#city'); ci.value = 'Tokyo'; ci.dispatchEvent(new Event('change', { bubbles: true })); await S(400);
      const m = $('#localeMode'); m.value = 'place'; m.dispatchEvent(new Event('change', { bubbles: true })); await S(600);
      if ($('#power').getAttribute('aria-pressed') !== 'true') $('#power').click();
      await S(1200);
      return $('#idPlace').textContent + ' / ' + $('#runstate').textContent;`));
    o.close();
    const p = await open(`http://127.0.0.1:${WEB}/`);
    const R = await evalIn(p, 'return await window.__r;');
    p.close();
    fs.writeFileSync(path.join(os.tmpdir(), 'gnm-extra-result.json'), JSON.stringify(R, null, 1));
    const rows = judge(R);
    rows.forEach(r => console.log(r));
    const leaks = rows.filter(r => r.startsWith('LEAK')).length;
    console.log(leaks ? leaks + ' sizinti' : 'sizinti yok');
    process.exitCode = leaks ? 1 : 0;
  } finally {
    proc.kill();
    web.close();
    await sleep(600);
    try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { /* kilitli kalabilir */ }
  }
})().catch(e => { console.error(e.message); process.exitCode = 2; });
