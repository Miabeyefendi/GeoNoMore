// Kopru sayfaya NE gonderiyor? Eskiden ayarin tamami window.postMessage ile
// herkese acikti: site listeleri, kayitli yerler, harita adresindeki anahtar.
// Burada hem sizan seyler hem de suzulmus ayarla motorun ayni sonucu verdigi
// olculuyor.
//   node src/tests/test-bridge.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'extension');
const read = f => fs.readFileSync(path.join(SRC, f), 'utf8');
const E = require(path.join(SRC, 'core', 'engine.js'));

const NOW = Date.UTC(2026, 10, 24, 12, 0, 0);

const FULL = {
  enabled: true, siteMode: 'all', siteList: [],
  lat: 35.68, lon: 139.69, privacy: 'medium', exact: false,
  timeZone: 'Asia/Tokyo', locale: 'ja-JP', localeSpoof: true,
  logging: true, gpc: true, fpCanvas: true, watchInterval: 5,
  accuracyMode: 'auto', jitterPeriod: 'day',
  tiles: 'custom', tilesCustom: 'https://harita.example/{z}/{x}/{y}.png?key=SECRETKEY',
  language: 'tr', theme: 'dark', city: 'Tokyo', country: 'JP',
  presets: {
    Home: { lat: 41.1234, lon: 29.5678, timeZone: 'Europe/Istanbul' },
    Office: { lat: 48.8566, lon: 2.3522, timeZone: 'Europe/Paris' }
  },
  activePreset: 'Home',
  siteProfiles: [
    { pattern: 'bank.example', lat: 1, lon: 1, timeZone: 'Etc/UTC' },
    { pattern: 'test.example', lat: 51.5, lon: -0.12, timeZone: 'Europe/London' }
  ],
  override: { host: 'other.example', until: 'browser', lat: 2, lon: 2 },
  schedule: { on: true, offset: 0, entries: [
    { preset: 'Office', days: [0, 1, 2, 3, 4, 5, 6], time: '09:00' }
  ] }
};

function bridge(config, origin, opts) {
  opts = opts || {};
  const sent = [];
  // Gunluge gercekten giden her sey: koprunun kendi satirlari (acikken) ve
  // arka plana yollananlar
  const logged = [];
  const relayed = [];
  let logOn = true, realAsked = 0;
  const handlers = {};
  let open = 0;
  const ctx = vm.createContext({ console, setTimeout, clearTimeout, crypto: require('crypto').webcrypto });
  ctx.__gnmEngine = E;
  ctx.GNM_LOG = { via() {}, add(s, e, d) { if (logOn) logged.push({ e, d }); }, enable(v) { logOn = v !== false; } };
  ctx.location = { origin: origin, href: (origin === 'null' ? 'about:blank' : origin + '/sayfa?token=GIZLI#parca') };
  if (opts.windowOrigin) ctx.origin = opts.windowOrigin;
  ctx.navigator = { geolocation: { getCurrentPosition() { realAsked++; } } };
  const attrs = { 'data-gnm-ok': 'KANAL' };
  ctx.document = {
    documentElement: {
      hasAttribute: k => k in attrs,
      getAttribute: k => attrs[k],
      removeAttribute: k => { delete attrs[k]; }
    }
  };
  ctx.CustomEvent = function (type, init) { this.type = type; this.detail = init && init.detail; };
  ctx.dispatchEvent = ev => sent.push({ type: ev.type, msg: JSON.parse(ev.detail) });
  ctx.addEventListener = (type, fn) => { handlers[type] = fn; };
  ctx.postMessage = () => { open++; };
  ctx.window = ctx;
  if (opts.now) vm.runInContext('Date.now = function () { return ' + opts.now + '; };', ctx);
  ctx.chrome = {
    runtime: { sendMessage(m) { relayed.push(m); }, lastError: null },
    extension: { inIncognitoContext: !!opts.incognito },
    storage: {
      local: { get: (k, cb) => cb({ config: config }) },
      onChanged: { addListener() {} }
    }
  };
  vm.runInContext(read('content/bridge.js'), ctx, { filename: 'bridge.js' });
  return { sent, handlers, attrs, logged, relayed, open: () => open, realAsked: () => realAsked };
}

const cfgOf = b => b.sent[b.sent.length - 1].msg.cfg;
let n = 0;
const ok = () => { n++; };

// 1. Yalniz ozel kanal; isaret okunur okunmaz siliniyor.
{
  const b = bridge(FULL, 'https://test.example');
  assert.strictEqual(b.open(), 0, 'postMessage kullanilmamali');
  assert.ok(b.sent.length >= 1 && b.sent.every(s => s.type === 'KANALb'), 'yalniz kanal olayi');
  assert.ok(!('data-gnm-ok' in b.attrs), 'isaret silinmeli');
  assert.deepStrictEqual(Object.keys(b.handlers), ['KANALp'], 'yalniz kanal dinlenmeli, message degil');
  ok();
}

// 2. Gizli kalmasi gerekenler hicbir durumda gitmiyor.
{
  const s = JSON.stringify(cfgOf(bridge(FULL, 'https://test.example')));
  ['SECRETKEY', 'harita.example', 'bank.example', 'other.example', 'Home', 'Office', '41.1234',
    'tilesCustom', 'siteList', 'activePreset', '"city"', '"country"', '"language"', '"theme"'
  ].forEach(x => assert.ok(s.indexOf(x) < 0, 'sayfaya gitmemeli: ' + x));
  // Koordinat, rota, zamanlama, kayitli yer ve site kurali hic gitmiyor
  ['"lat"', '"lon"', '35.68', '139.69', '51.5', '48.8566', 'presets', 'siteProfiles', 'override',
    'schedule', '"points"', 'privacy', 'accuracyMode'
  ].forEach(x => assert.ok(s.indexOf(x) < 0, 'sayfaya gitmemeli: ' + x));
  const c = JSON.parse(s);
  assert.deepStrictEqual(c.prof, { timeZone: 'Europe/London', locale: 'ja-JP' }, 'yalniz su anki dilim ve dil');
  assert.ok(c.until > Date.now() - 1000 && c.until <= Date.now() + 61000, 'zamanlama acikken sinir bildirilmeli');
  assert.strictEqual(c.fpCanvas, true, 'parmak izi bayragi gitmeli');
  ok();
}

// 3. Kapali ya da site haric: konuma dair hicbir sey yok.
[
  Object.assign({}, FULL, { enabled: false }),
  Object.assign({}, FULL, { siteMode: 'except', siteList: ['test.example'] }),
  Object.assign({}, FULL, { siteMode: 'only', siteList: ['baska.example'] })
].forEach(c => {
  const b = bridge(c, 'https://test.example');
  const m = b.sent[b.sent.length - 1].msg;
  assert.strictEqual(m.active, false);
  const s = JSON.stringify(m.cfg);
  ['"lat"', '"lon"', 'timeZone', 'locale":', 'motion', 'schedule', 'presets', 'siteProfiles',
    'override', 'SECRETKEY', '41.1234', 'bank.example', 'test.example'
  ].forEach(x => assert.ok(s.indexOf(x) < 0, 'kapaliyken gitmemeli: ' + x));
  ok();
});

// 4. Sayfanin istedigi konum ve aldigi dilim, tam ayarla motorun verdigi olmali.
{
  const cases = {
    'site kurali': ['https://test.example', FULL],
    'zamanlama': ['https://baska.example', FULL],
    'hareket': ['https://baska.example', Object.assign({}, FULL, {
      schedule: { on: false, entries: [] },
      motion: { on: true, profile: 'walking', speed: 5, pause: 0, loop: 'pingpong', startedAt: NOW - 600000,
        points: [[35.68, 139.69], [35.70, 139.72]] }
    })],
    'gecici kilma': ['https://other.example', FULL]
  };
  Object.keys(cases).forEach(name => {
    const [origin, full] = cases[name];
    [NOW, NOW + 3600000, NOW + 86400000].forEach(t => {
      const b = bridge(full, origin, { now: t });
      const page = cfgOf(b);
      assert.strictEqual(page.prof.timeZone, E.resolve(full, t, origin).timeZone, name + ' dilim @' + t);
      b.handlers['KANALp']({ detail: JSON.stringify({ __gnm: 3, id: 9 }) });
      const reply = b.sent[b.sent.length - 1].msg;
      assert.deepStrictEqual(reply.pos, JSON.parse(JSON.stringify(E.position(full, t, origin))), name + ' konum @' + t);
    });
    assert.strictEqual(!!cfgOf(bridge(full, origin)).moving, name === 'hareket', name);
    ok();
  });
  // Sinir gecildi: sayfa soruyor, guncel dilim donuyor; kapaliyken cevap yok
  const b = bridge(FULL, 'https://baska.example', { now: NOW });
  b.handlers['KANALp']({ detail: JSON.stringify({ __gnm: 5 }) });
  const m = b.sent[b.sent.length - 1].msg;
  assert.strictEqual(m.__gnm, 6);
  assert.strictEqual(m.prof.timeZone, E.resolve(FULL, NOW, 'https://baska.example').timeZone);
  const off = bridge(Object.assign({}, FULL, { enabled: false }), 'https://baska.example');
  const count = off.sent.length;
  off.handlers['KANALp']({ detail: JSON.stringify({ __gnm: 5 }) });
  assert.strictEqual(off.sent.length, count);
  ok();
}

// 5. "Buradayim" yalniz kanaldan; sayfa kanal adini bilmeden hicbir sey isteyemez.
{
  const b = bridge(FULL, 'https://test.example');
  const before = b.sent.length;
  b.handlers['KANALp']({ detail: JSON.stringify({ __gnm: 0 }) });
  assert.strictEqual(b.sent.length, before + 1, 'kanaldan gelen selama ayar yollanmali');
  assert.doesNotThrow(() => b.handlers['KANALp']({ detail: 'bozuk{' }));
  ok();
}

// 6. Gunluk: tam adres hicbir zaman yazilmaz; kapali, haric ve gizli
// pencerede hicbir sey yazilmaz, sayfadan gelen kayit da iletilmez.
{
  const pageLog = JSON.stringify({ __gnm: 2, log: [{ s: 'patch', e: 'geo.watch.tick', d: { lat: 41.123, lon: 29.456 } }] });
  const on = bridge(FULL, 'https://test.example');
  on.handlers['KANALp']({ detail: pageLog });
  assert.strictEqual(on.relayed.length, 1, 'acikken sayfa kaydi iletilir');
  assert.ok(on.logged.length > 0);
  assert.ok(!/GIZLI|parca|sayfa/.test(JSON.stringify(on.logged)), 'tam adres yazilmamali: ' + JSON.stringify(on.logged));
  ok();
  [
    [Object.assign({}, FULL, { enabled: false }), {}],
    [Object.assign({}, FULL, { siteMode: 'except', siteList: ['test.example'] }), {}],
    [FULL, { incognito: true }]
  ].forEach(([c, o]) => {
    const b = bridge(c, 'https://test.example', o);
    b.handlers['KANALp']({ detail: pageLog });
    b.handlers['KANALp']({ detail: JSON.stringify({ __gnm: 3, id: 1 }) });
    assert.deepStrictEqual(b.logged, [], 'kayit olmamali');
    assert.deepStrictEqual(b.relayed, [], 'sayfa kaydi iletilmemeli');
    ok();
  });
}

// 7. about:blank / srcdoc: site kurali miras alinan adrese gore. location.origin
// "null" iken "yalniz bu siteler" kipinde korunan sitenin cercevesi GERCEK
// konumu aliyordu.
{
  const only = Object.assign({}, FULL, { siteMode: 'only', siteList: ['test.example'], schedule: { on: false } });
  const b = bridge(only, 'null', { windowOrigin: 'https://test.example' });
  assert.strictEqual(b.sent[b.sent.length - 1].msg.active, true, 'listedeki sitenin bos cercevesi acik olmali');
  b.handlers['KANALp']({ detail: JSON.stringify({ __gnm: 3, id: 1 }) });
  assert.strictEqual(b.realAsked(), 0, 'gercek konum istenmemeli');
  // Miras alinan adrese gore site kurali uygulaniyor
  const reply = b.sent[b.sent.length - 1].msg;
  assert.ok(Math.abs(reply.pos.latitude - 51.5) < 1, 'site kuralindaki yer verilmeli: ' + JSON.stringify(reply));
  assert.strictEqual(b.sent[0].msg.cfg.prof.timeZone, 'Europe/London');
  const ex = Object.assign({}, FULL, { siteMode: 'except', siteList: ['test.example'] });
  assert.strictEqual(bridge(ex, 'null', { windowOrigin: 'https://test.example' }).sent.pop().msg.active, false, 'haric sitenin cercevesi de haric');
  ok();
  // Adres hic bilinemiyorsa (opak cerceve) gercek konum verilmez
  const u = bridge(only, 'null', { windowOrigin: 'null' });
  u.handlers['KANALp']({ detail: JSON.stringify({ __gnm: 3, id: 7 }) });
  assert.strictEqual(u.realAsked(), 0, 'bilinmeyen adreste gercek konum istenmemeli');
  const last = u.sent[u.sent.length - 1].msg;
  assert.ok(last.__gnm === 4 && last.error && last.error.code === 1, 'izin yok cevabi');
  ok();
}

// 8. Gercek dil kipi: sayfada dil taklidi kapali, IP-geo cevabi icin yalniz
// sahte yerin ulke kodu. Durdurulan site ve Cloudflare kutusu: konuma dair
// hicbir sey yok, durdurma listesi sayfaya gitmez.
{
  const real = cfgOf(bridge(Object.assign({}, FULL, { localeMode: 'real' }), 'https://baska.example'));
  assert.strictEqual(real.localeSpoof, false);
  assert.strictEqual(real.cc, 'JP');
  const place = cfgOf(bridge(Object.assign({}, FULL, { localeMode: 'place' }), 'https://baska.example'));
  assert.strictEqual(place.localeSpoof, true);
  assert.strictEqual(place.cc, undefined);
  ok();
  [['https://test.example', { pausedSites: ['test.example'] }], ['https://challenges.cloudflare.com', {}]].forEach(([origin, extra]) => {
    const b = bridge(Object.assign({}, FULL, extra), origin);
    const m = b.sent[b.sent.length - 1].msg;
    assert.strictEqual(m.active, false, origin);
    const s = JSON.stringify(m.cfg);
    ['"lat"', 'timeZone', 'pausedSites', '"cc"'].forEach(x => assert.ok(s.indexOf(x) < 0, 'gitmemeli: ' + x));
    ok();
  });
}

console.log('bridge: ' + n + ' kontrol gecti');
