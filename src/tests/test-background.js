// Arka planı sahte bir chrome API'siyle çalıştırıp doğrular.
// İki şey sınanıyor:
//   1. tarayıcı geneli ayarlar (Accept-Language başlığı, WebRTC, rozet)
//   2. log'un tek yazarı burası. Kırpma, kapatma ve sayfadan gelen bozuk kaydı
//      temizleme burada olmazsa hiçbir yerde olmaz.
//   node test-background.js

const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

// Kaynak tek yerde: src/extension. extensions/ altindakiler buradan uretiliyor.
const SRC_ROOT = path.join(__dirname, '..', 'extension');

const SRC = path.join(SRC_ROOT, 'background', 'index.js');

let CONFIG = null;
let LOG = [];
const calls = { rules: [], webrtc: [], net: [] };
const listeners = {};

function storageGet(keys, cb) {
  const want = Array.isArray(keys) ? keys : [keys];
  const out = {};
  if (want.indexOf('config') !== -1) out.config = CONFIG;
  if (want.indexOf('log') !== -1) out.log = LOG;
  cb(out);
}

const chrome = {
  runtime: {
    lastError: null,
    getManifest: () => ({ version: '3.0.0' }),
    getURL: p => 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/' + p,
    onInstalled: { addListener: f => { listeners.installed = f; } },
    onStartup: { addListener: () => {} },
    onMessage: { addListener: f => { listeners.message = f; } }
  },
  storage: {
    local: {
      get: storageGet,
      set: (o, cb) => { if ('log' in o) LOG = o.log; if (cb) cb(); },
      remove: (k, cb) => { (calls.removed = calls.removed || []).push(k); if ([].concat(k).indexOf('log') >= 0) LOG = []; if (cb) cb(); }
    },
    onChanged: { addListener: () => {} }
  },
  action: {
    setBadgeText: (o, cb) => { calls.badge = o.text; if (cb) cb(); },
    setBadgeBackgroundColor: (o, cb) => { if (cb) cb(); }
  },
  declarativeNetRequest: {
    updateDynamicRules: (o, cb) => { calls.rules.push(o); if (cb) cb(); }
  },
  privacy: {
    network: {
      webRTCIPHandlingPolicy: {
        set: (o, cb) => { calls.webrtc.push(['set', o.value]); if (cb) cb(); },
        clear: (o, cb) => { calls.webrtc.push(['clear']); if (cb) cb(); }
      },
      networkPredictionEnabled: {
        set: (o, cb) => { calls.net.push(['predict', o.value]); if (cb) cb(); },
        clear: (o, cb) => { calls.net.push(['predict', 'clear']); if (cb) cb(); }
      }
    },
    websites: {
      hyperlinkAuditingEnabled: {
        set: (o, cb) => { calls.net.push(['ping', o.value]); if (cb) cb(); },
        clear: (o, cb) => { calls.net.push(['ping', 'clear']); if (cb) cb(); }
      }
    }
  }
};

const ctx = vm.createContext({ chrome, console, Promise });
vm.runInContext(fs.readFileSync(SRC, 'utf8'), ctx, { filename: 'background/index.js' });

// DNR cagrisini sirasina gore degil, sildigi ilk kural numarasina gore bul:
// yeni bir kural grubu eklenince sira kayiyor, testler kirilmasin.
function ruleCall(id) {
  return calls.rules.find(c => c.removeRuleIds && c.removeRuleIds[0] === id);
}

function sync(config) {
  CONFIG = config;
  calls.rules.length = 0;
  calls.webrtc.length = 0;
  calls.net.length = 0;
  listeners.installed({ reason: 'install' });
}

// Log yazmaları zincirlenmiş sözler üzerinden gidiyor, bitmelerini bekle
async function settled() {
  for (let i = 0; i < 6; i++) await vm.runInContext('gnmLogChain', ctx);
}

const cfg = extra => Object.assign({
  enabled: true, siteMode: 'all', siteList: [],
  locale: 'tr-TR', acceptLanguage: true, webrtc: true,
  logging: true, logMax: 1000
}, extra);

// vm içinde üretilen diziler farklı prototipte, deepStrictEqual takılıyor.
// Karşılaştırmadan önce sade veriye çeviriyoruz.
const plain = v => JSON.parse(JSON.stringify(v));
const events = () => plain(LOG).map(e => e.e);

// Not: içerik betiği kapsamı artık burada değil. Betikler manifest'te statik
// tanımlı, hangi sayfada etkin olduğuna engine.activeFor karar veriyor ve
// testi test-engine.js'te (17. kontrol).

// 1. Kapalıyken tarayıcı ayarları geri verilir.
{
  sync(cfg({ enabled: false }));
  assert.deepStrictEqual(calls.webrtc, [['clear']], 'kapalıyken WebRTC ayarı bırakılmalı');
  // Karo kuralı ayardan bağımsız, harita uzantı kapalıyken de çiziliyor.
  // Kapalıyken kalan TEK kural o olmalı, dil kuralı düşmeli.
  const kapali = plain(calls.rules[0].addRules);
  assert.strictEqual(kapali.length, 1, 'kapalıyken yalnız karo kuralı kalmalı');
  assert.strictEqual(kapali[0].id, 2, 'kalan kural karo kuralı olmalı');
  assert.strictEqual(kapali[0].action.requestHeaders[0].header, 'Referer',
    'karo kuralı Referer yazmalı');
  assert.deepStrictEqual(kapali[0].condition.requestDomains,
    ['tile.openstreetmap.org', 'tile.openstreetmap.de'],
    'karo kuralı yalnız karo sunucularına uygulanmalı');
  assert.deepStrictEqual(kapali[0].condition.resourceTypes, ['image'],
    'karo kuralı yalnız resim isteklerine uygulanmalı');
  assert.strictEqual(calls.badge, '', 'kapalıyken rozet boş olmalı');
}

// 2. Açıkken rozet ve WebRTC korumasi kurulur.
{
  sync(cfg());
  assert.deepStrictEqual(calls.webrtc, [['set', 'default_public_interface_only']]);
  assert.strictEqual(calls.badge, 'ON');
}

// 3. Accept-Language değeri dile göre kurulur, kapatılabilir.
{
  sync(cfg({ locale: 'tr-TR' }));
  const header = calls.rules[0].addRules[0].action.requestHeaders[0];
  assert.strictEqual(header.header, 'Accept-Language');
  assert.strictEqual(header.value, 'tr-TR,tr;q=0.9,en;q=0.8');

  sync(cfg({ locale: 'en-US' }));
  assert.strictEqual(calls.rules[0].addRules[0].action.requestHeaders[0].value, 'en-US,en;q=0.9',
    'ingilizce için ikinci kez en eklenmemeli');

  sync(cfg({ acceptLanguage: false }));
  const kalan = plain(calls.rules[0].addRules);
  assert.strictEqual(kalan.length, 1, 'kapatılınca dil kuralı düşmeli, karo kuralı kalmalı');
  assert.strictEqual(kalan[0].id, 2, 'kalan kural karo kuralı olmalı');
}

// 4. WebRTC kapatılabilir, kapatınca ayar tarayıcıya geri verilir.
{
  sync(cfg({ webrtc: false }));
  assert.deepStrictEqual(calls.webrtc, [['clear']]);
}

(async function () {
  // 5. Arka planın kendi yaptıkları log'a düşer.
  {
    LOG = [];
      sync(cfg());
    await settled();
    const e = events();
    ['installed', 'sync', 'dnr.set', 'webrtc.set'].forEach(function (want) {
      assert.ok(e.indexOf(want) !== -1, want + ' kaydı yok. Olanlar: ' + e.join(','));
    });
    assert.ok(plain(LOG).every(r => r.s === 'bg'), 'arka plan kayıtları bg kaynaklı olmalı');
  }

  // 6. İçerik betiğinden gelen kayıtlar eklenir.
  {
    LOG = [];
    listeners.message({ __gnmLog: [{ t: 111, s: 'patch', e: 'geo.get', d: { lat: 1 } }] }, {});
    await settled();
    const row = plain(LOG)[0];
    assert.strictEqual(row.s, 'patch');
    assert.strictEqual(row.e, 'geo.get');
    assert.strictEqual(row.d, '{"lat":1}', 'ayrıntı metne çevrilmeli');
  }

  // 7. Kayıt kapalıyken hiçbir şey yazılmaz.
  {
    LOG = [];
    CONFIG = cfg({ logging: false });
    listeners.message({ __gnmLog: [{ t: 1, s: 'patch', e: 'geo.get', d: 'x' }] }, {});
    await settled();
    assert.strictEqual(LOG.length, 0, 'kayıt kapalıyken yazmamalı');
  }

  // 8. Tavan aşılınca en eskiler düşer, en yeniler kalır.
  {
    LOG = [];
    CONFIG = cfg({ logMax: 10 });
    for (let i = 0; i < 25; i++) {
      listeners.message({ __gnmLog: [{ t: i, s: 'patch', e: 'n' + i, d: '' }] }, {});
    }
    await settled();
    assert.strictEqual(LOG.length, 10, 'tavana kırpılmalı');
    assert.strictEqual(plain(LOG)[0].e, 'n15', 'en eskiler düşmeli');
    assert.strictEqual(plain(LOG)[9].e, 'n24', 'en yeni kalmalı');
  }

  // 9. Sayfadan gelen kaydın alanları temizlenir. Sayfa mesajı taklit edebilir,
  //     devasa ya da bozuk bir kayıtla log'u şişirmesine izin yok.
  {
    LOG = [];
    CONFIG = cfg();
    listeners.message({
      __gnmLog: [{ t: 'saat degil', s: 'x'.repeat(50), e: 'y'.repeat(90), d: 'z'.repeat(2000) }]
    }, {});
    await settled();
    const row = plain(LOG)[0];
    assert.strictEqual(typeof row.t, 'number', 'bozuk zaman damgası sayıya dönmeli');
    assert.strictEqual(row.s.length, 12, 'kaynak kırpılmalı');
    assert.strictEqual(row.e.length, 40, 'olay adı kırpılmalı');
    assert.ok(row.d.length <= 501, 'ayrıntı kırpılmalı, uzunluk: ' + row.d.length);
    assert.ok(row.d.endsWith('…'), 'kırpılan ayrıntı işaretlenmeli');
  }

  // 10. Tek parti 50 kayıtla sınırlı, sayfa log'u sel altında bırakamaz.
  {
    LOG = [];
    CONFIG = cfg();
    const flood = [];
    for (let i = 0; i < 200; i++) flood.push({ t: i, s: 'patch', e: 'f', d: '' });
    listeners.message({ __gnmLog: flood }, {});
    await settled();
    assert.strictEqual(LOG.length, 50, 'parti başına tavan uygulanmalı');
  }

  // 11. DNS on cozumleme ve ping: acikken kapatilir, uzanti ya da ayar
  // kapaninca tarayiciya geri verilir. Eski kayitta anahtar yoksa acik sayilir.
  {
    sync(cfg());
    assert.deepStrictEqual(plain(calls.net), [['predict', false], ['ping', false]],
      'anahtar yokken ikisi de kapatilmali');
    sync(cfg({ noPrediction: false }));
    assert.deepStrictEqual(plain(calls.net), [['predict', 'clear'], ['ping', false]],
      'ayar kapaninca on cozumleme tarayiciya birakilmali');
    sync(cfg({ enabled: false }));
    assert.deepStrictEqual(plain(calls.net), [['predict', 'clear'], ['ping', 'clear']],
      'uzanti kapaliyken ikisi de birakilmali');
  }

  // 12. GPC ve takip parametresi kurallari. Her biri AYRI cagrida: tek cagri
  // toptan oldugu icin Chrome parametre ifadesini reddedince GPC de dusuyordu
  // (gercek tarayicida leak-check.js buldu, sahte API yakalamiyordu).
  {
    sync(cfg());
    const gcall = plain(ruleCall(3));
    assert.deepStrictEqual(gcall.removeRuleIds, [3], 'GPC kurali kendi cagrisinda once silinmeli');
    const gpc = gcall.addRules.find(r => r.id === 3);
    assert.ok(gpc, 'GPC kurali kurulmali');
    assert.deepStrictEqual(gpc.action.requestHeaders[0], { header: 'Sec-GPC', operation: 'set', value: '1' });

    const scall = plain(ruleCall(4));
    assert.deepStrictEqual(scall.removeRuleIds, [4, 5, 6, 7], 'parametre kurallari her seferinde once silinmeli');
    const strips = scall.addRules;
    assert.ok(strips.length >= 2 && strips.every(r => r.id >= 4 && r.id <= 7), 'parametre kurallari 4..7 araliginda');
    // Chrome 2 KB derleme siniri: 27 adlik tek ifade reddediliyordu, grup kucuk kalmali
    strips.forEach(r => assert.ok(r.condition.regexFilter.split('|').length <= 9,
      'tek ifade en cok 9 ad: ' + r.condition.regexFilter));
    const any = url => strips.some(r => new RegExp(r.condition.regexFilter).test(url));
    assert.ok(any('https://a.example/x?utm_source=news&id=7'), 'utm_source eslesmeli');
    assert.ok(any('https://a.example/x?id=7&fbclid=abc'), 'fbclid eslesmeli');
    assert.ok(any('https://a.example/x?mkt_tok=1'), 'listenin son adi da eslesmeli');
    assert.ok(!any('https://a.example/x?utm_foo=1'), 'listede olmayan utm_ eslesmemeli');
    assert.ok(!any('https://a.example/x?xgclid=1'), 'parametre adinin parcasi eslesmemeli');
    // Dongu guvencesi: her ifadenin eslestirdigi her ad silinen listede
    const inRegex = [];
    strips.forEach(r => {
      const removed = r.action.redirect.transform.queryTransform.removeParams;
      const names = r.condition.regexFilter.match(/\(([^)]*)\)/)[1].split('|');
      names.forEach(n => assert.ok(removed.includes(n), n + ' eslesiyor ama silinmiyor, dongu olur'));
      inRegex.push(...names);
      assert.deepStrictEqual(r.condition.resourceTypes, ['main_frame', 'sub_frame'],
        'yalniz sayfa ve cerceve adreslerine uygulanmali');
    });
    assert.deepStrictEqual(inRegex.slice().sort(),
      strips[0].action.redirect.transform.queryTransform.removeParams.slice().sort(),
      'gruplar birlikte listenin tamamini kapsamali');

    sync(cfg({ gpc: false, stripParams: false }));
    assert.strictEqual(plain(ruleCall(3)).addRules.length, 0, 'GPC kapaninca kural kalmamali');
    assert.strictEqual(plain(ruleCall(4)).addRules.length, 0, 'parametre ayari kapaninca kural kalmamali');
    sync(cfg({ enabled: false }));
    assert.strictEqual(plain(ruleCall(3)).addRules.length + plain(ruleCall(4)).addRules.length, 0,
      'uzanti kapaliyken kural kalmamali');
  }

  // 12b. Acilis degeri (Server-Timing). Sayfa yamasi ayari gec aliyor, ilk
  // betikler gercek dilimi okuyordu. Uzantinin kapali oldugu siteye ve kendi
  // dilimi olabilecek siteye sahte deger GITMEMELI.
  {
    const boot = c => { sync(cfg(Object.assign({ challengeReal: false }, c))); const r = plain(ruleCall(8)); return r && r.addRules[0]; };
    let r = boot({ timeZone: 'Asia/Tokyo', locale: 'ja-JP' });
    assert.ok(r, 'acikken acilis kurali kurulmali');
    assert.deepStrictEqual(r.action.responseHeaders[0],
      { header: 'Server-Timing', operation: 'append', value: 'gnm;desc="Asia/Tokyo|ja-JP"' },
      'yanit basligina eklenmeli, sitenin kendi kaydi silinmemeli');
    assert.deepStrictEqual(r.condition.resourceTypes, ['main_frame', 'sub_frame'], 'yalniz belge yanitlari');
    assert.ok(!r.condition.excludedRequestDomains, 'site kurali yokken haric alan olmamali');

    r = boot({ timeZone: 'Asia/Tokyo', locale: 'ja-JP', localeSpoof: false });
    assert.strictEqual(r.action.responseHeaders[0].value, 'gnm;desc="Asia/Tokyo|"', 'dil sahteleme kapaliysa dil gitmemeli');

    r = boot({ timeZone: 'Asia/Tokyo', siteMode: 'except', siteList: ['*.bank.example'],
      siteProfiles: [{ pattern: 'mail.example', timeZone: 'Europe/Paris' }] });
    assert.deepStrictEqual(r.condition.excludedRequestDomains.sort(), ['bank.example', 'mail.example'],
      'kapali site ve kendi profili olan site haric tutulmali');

    r = boot({ timeZone: 'Asia/Tokyo', siteMode: 'only', siteList: ['a.example', 'mail.example'],
      siteProfiles: [{ pattern: 'mail.example' }] });
    assert.deepStrictEqual(r.condition.requestDomains, ['a.example'], 'only kipinde yalniz listedekiler, profilli olan disinda');
    assert.strictEqual(boot({ timeZone: 'Asia/Tokyo', siteMode: 'only', siteList: [] }), undefined,
      'only kipinde liste bossa hic gitmemeli');

    assert.strictEqual(boot({ timeZone: 'Asia/Tokyo', schedule: { on: true } }), undefined, 'zamanlama aciksa kural yok');
    assert.strictEqual(boot({ timeZone: 'Asia/Tokyo', override: { until: 'browser' } }), undefined, 'gecici kilma suruyorsa kural yok');
    assert.strictEqual(boot({ timeZone: 'Asia/Tokyo', enabled: false }), undefined, 'uzanti kapaliyken kural yok');
    assert.strictEqual(boot({ timeZone: 'Asia/Tokyo"; x=1', locale: '' }), undefined,
      'baslik degerini bozabilecek dilim reddedilmeli');
  }

  // 13. Tarayiciya ozel tercihler. API varsa kurulur, yoksa sessizce gecilir:
  // Chrome'da Firefox'un, Firefox'ta Chrome'un ayari "desteklenmiyor" diye
  // her senkronda kayda dusmemeli.
  {
    LOG = [];
    sync(cfg());
    await settled();
    assert.ok(!events().some(e => /^(topics|fledge|admeasure|etp)\./.test(e)),
      'olmayan tarayiciya ozel API kayda dusmemeli');

    const W = chrome.privacy.websites;
    const fake = name => ({
      set: (o, cb) => { calls.net.push([name, o.value]); if (cb) cb(); },
      clear: (o, cb) => { calls.net.push([name, 'clear']); if (cb) cb(); }
    });
    W.topicsEnabled = fake('topics');
    W.fledgeEnabled = fake('fledge');
    W.adMeasurementEnabled = fake('admeasure');
    W.trackingProtectionMode = fake('etp');

    sync(cfg());
    const got = plain(calls.net).filter(c => c[0] !== 'predict' && c[0] !== 'ping');
    assert.deepStrictEqual(got,
      [['topics', false], ['fledge', false], ['admeasure', false], ['etp', 'clear']],
      'Sandbox varsayilan kapanmali, izleme korumasi varsayilan dokunulmamali');

    sync(cfg({ etpAlways: true, noSandbox: false }));
    const got2 = plain(calls.net).filter(c => c[0] !== 'predict' && c[0] !== 'ping');
    assert.deepStrictEqual(got2,
      [['topics', 'clear'], ['fledge', 'clear'], ['admeasure', 'clear'], ['etp', 'always']],
      'ayarlar tersine donunce tercihler de donmeli');

    delete W.topicsEnabled; delete W.fledgeEnabled;
    delete W.adMeasurementEnabled; delete W.trackingProtectionMode;
  }

  // 14. Gizli pencereden gelen kayit diske yazilmaz.
  {
    await settled();
    LOG = []; CONFIG = cfg({ timeline: true });
    listeners.message({ __gnmLog: [{ s: 'patch', e: 'geo.fake', d: { lat: 1, lon: 2, origin: 'https://gizli.example' } }] }, { tab: { incognito: true } });
    await settled();
    assert.deepStrictEqual(plain(LOG), [], 'gizli pencere kaydi yazilmamali');
  }

  // 15. Dil ve GPC basligi websocket, ping ve CSP raporunda da gitmeli.
  const added = () => calls.rules.reduce((a, c) => a.concat(plain(c.addRules || [])), []);
  const withHeader = h => added().filter(r => (r.action.requestHeaders || []).some(x => x.header === h));
  {
    sync(cfg({ gpc: true }));
    ['Accept-Language', 'Sec-GPC'].forEach(h => {
      const types = withHeader(h).reduce((a, r) => a.concat(r.condition.resourceTypes), []);
      ['main_frame', 'sub_frame', 'xmlhttprequest', 'websocket', 'ping', 'csp_report', 'object', 'other']
        .forEach(t => assert.ok(types.indexOf(t) >= 0, h + ' kuralinda eksik tur: ' + t));
    });
  }

  // 16. Dil basligi site kipine uyar: sayfadaki dil ile baslik celismesin.
  {
    const split = () => {
      const rs = withHeader('Accept-Language');
      return {
        nav: rs.find(r => r.condition.resourceTypes.indexOf('main_frame') >= 0),
        sub: rs.find(r => r.condition.resourceTypes.indexOf('main_frame') < 0),
        n: rs.length
      };
    };
    sync(cfg({ siteMode: 'only', siteList: ['a.com', '*.b.org'] }));
    let s = split();
    assert.strictEqual(s.n, 2);
    assert.deepStrictEqual(s.nav.condition.resourceTypes, ['main_frame', 'sub_frame']);
    assert.deepStrictEqual(s.nav.condition.requestDomains, ['a.com', 'b.org'], 'gezinme hedefe gore');
    assert.deepStrictEqual(s.sub.condition.initiatorDomains, ['a.com', 'b.org'], 'alt istekler isteyen sayfaya gore');
    assert.strictEqual(s.sub.condition.requestDomains, undefined);

    sync(cfg({ siteMode: 'except', siteList: ['a.com'], challengeReal: false }));
    s = split();
    assert.deepStrictEqual(s.nav.condition.excludedRequestDomains, ['a.com']);
    assert.deepStrictEqual(s.sub.condition.excludedInitiatorDomains, ['a.com']);

    sync(cfg({ siteMode: 'only', siteList: [] }));
    assert.strictEqual(withHeader('Accept-Language').length, 0, 'listede kimse yoksa baslik kurali yok');

    sync(cfg());
    s = split();
    assert.ok(!s.nav.condition.requestDomains && !s.sub.condition.initiatorDomains, 'her site kipinde sinir yok');
  }

  // 17. Harita Referer kurali yalniz uzantinin KENDI isteklerine uygulanir:
  // baska bir sitenin karo istegine GeoNoMore adresi eklenmemeli.
  {
    sync(cfg({ enabled: false }));
    const tile = withHeader('Referer')[0];
    assert.deepStrictEqual(tile.condition.initiatorDomains, ['abcdefghijklmnopabcdefghijklmnop']);
  }

  // 18. 5.1.2'den onceki kayitlar gercek adres ve konum iceriyor: guncellemede silinir.
  {
    const wipe = d => { calls.removed = []; CONFIG = cfg(); listeners.installed(d); return plain(calls.removed); };
    assert.deepStrictEqual(wipe({ reason: 'update', previousVersion: '5.1.1' }), [['log', 'timeline']]);
    assert.deepStrictEqual(wipe({ reason: 'update', previousVersion: '4.9.0' }), [['log', 'timeline']]);
    assert.deepStrictEqual(wipe({ reason: 'update', previousVersion: '5.1.2' }), []);
    assert.deepStrictEqual(wipe({ reason: 'update', previousVersion: '5.2.0' }), []);
    assert.deepStrictEqual(wipe({ reason: 'update', previousVersion: '5.10.0' }), []);
    assert.deepStrictEqual(wipe({ reason: 'install' }), []);
  }

  // 19. Dil kipi basliga yansir.
  {
    const lang = () => withHeader('Accept-Language').map(r => r.action.requestHeaders[0].value);
    sync(cfg({ localeMode: 'real' }));
    assert.deepStrictEqual(lang(), [], 'gercek dil kipinde baslik degismez');
    const boot = plain((ruleCall(8) || { addRules: [] }).addRules);
    assert.ok(!boot.length || /\|"$/.test(boot[0].action.responseHeaders[0].value), 'acilis degerinde dil olmamali');
    sync(cfg({ localeMode: 'en' }));
    assert.ok(lang().length && lang().every(v => /^en-US/.test(v)), 'Ingilizce kipinde en-US: ' + lang());
  }

  // 20. Cloudflare kutusu ve durdurulan siteler butun baslik kurallarinin disinda.
  {
    const CF = 'challenges.cloudflare.com';
    const rulesNow = () => withHeader('Accept-Language').concat(plain((ruleCall(8) || { addRules: [] }).addRules));
    ['all', 'only', 'except'].forEach(mode => {
      sync(cfg({ siteMode: mode, siteList: ['a.com'], pausedSites: ['bol.com'], timeZone: 'Asia/Tokyo' }));
      const rs = rulesNow();
      assert.ok(rs.length >= 3, mode + ': kurallar kurulmali');
      rs.forEach(r => {
        const c = r.condition;
        [CF, 'bol.com'].forEach(d => assert.ok((c.excludedRequestDomains || []).indexOf(d) >= 0, mode + ' kural ' + r.id + ' hedefte haric degil: ' + d));
        if (c.resourceTypes.indexOf('main_frame') < 0) [CF, 'bol.com'].forEach(d => assert.ok((c.excludedInitiatorDomains || []).indexOf(d) >= 0, 'kural ' + r.id + ' isteyende haric degil: ' + d));
      });
    });
    sync(cfg({ challengeReal: false }));
    assert.ok(rulesNow().every(r => (r.condition.excludedRequestDomains || []).indexOf(CF) < 0), 'ayar kapaliyken muafiyet yok');
  }

  // 21. Firefox: worker betigi yanitinin basina yama. Yalniz worker istekleri,
  // yalniz uzantinin acik oldugu sitede; asil baytlar aynen arkadan gidiyor.
  {
    let listener = null, filter = null;
    const fchrome = Object.assign({}, chrome, {
      webRequest: {
        filterResponseData: () => (filter = { out: [], write(b) { this.out.push(Buffer.from(b).toString('utf8')); }, close() { this.closed = true; } }),
        onBeforeSendHeaders: { addListener: f => { listener = f; } },
        onCompleted: { addListener: () => {} },
        onErrorOccurred: { addListener: () => {} }
      }
    });
    const f = vm.createContext({ chrome: fchrome, console, Promise, URL, TextEncoder, TextDecoder, Uint8Array });
    ['core/engine.js', 'content/injected.js', 'background/index.js'].forEach(n =>
      vm.runInContext(fs.readFileSync(path.join(SRC_ROOT, n), 'utf8'), f, { filename: n }));
    let id = 0;
    const serve = (config, dest, body) => {
      CONFIG = config;
      filter = null;
      listener({ requestId: String(++id), url: 'https://a.test/w.js', requestHeaders: [{ name: 'Sec-Fetch-Dest', value: dest }] });
      if (!filter) return null;
      filter.ondata({ data: new TextEncoder().encode(body) });
      filter.onstop();
      assert.ok(filter.closed, 'filtre kapatilmali');
      return filter.out.join('');
    };
    const c = cfg({ timeZone: 'Asia/Tokyo' });
    const sw = serve(c, 'serviceworker', 'self.x = 1;');
    assert.ok(sw.endsWith('self.x = 1;') && sw.includes('"tz":"Asia/Tokyo"') && sw.includes('"sw":true'), 'service worker yamali olmali');
    assert.ok(!/\bgnm[A-Z]/.test(sw), 'yama metni uzanti adini tasimamali');
    // Adi gnm ile baslayan site: origin degeri yeniden adlandirmadan etkilenmemeli (URL kucuk harfe cevirir)
    const odd = (() => { CONFIG = c; filter = null; listener({ requestId: 'odd', url: 'https://gnmfoo.test/w.js', requestHeaders: [{ name: 'Sec-Fetch-Dest', value: 'worker' }] });
      filter.ondata({ data: new TextEncoder().encode('z')}); filter.onstop(); return filter.out.join(''); })();
    assert.ok(odd.includes('"origin":"https://gnmfoo.test"') && odd.endsWith('z'), 'origin degeri bozulmamali');
    assert.ok(serve(c, 'sharedworker', '/* a */\n"use strict";\nx = 1;').startsWith('"use strict";\n'), 'katilik korunmali');
    assert.strictEqual(serve(c, 'script', 'y'), null, 'worker olmayan istege dokunulmamali');
    assert.strictEqual(serve(cfg({ enabled: false }), 'worker', 'y'), 'y', 'kapaliyken asil betik');
    assert.strictEqual(serve(cfg({ timeZone: 'Asia/Tokyo', pausedSites: ['a.test'] }), 'worker', 'y'), 'y', 'durdurulan sitede asil betik');
    assert.strictEqual(serve(cfg({ timeZone: 'Asia/Tokyo', workerPatch: false }), 'worker', 'y'), 'y', 'ayar kapaliyken asil betik');
    // Uretilen metin gercekten bir worker dunyasinda calisiyor mu, ve site
    // kendi fetch isleyicisiyle worker betigini onbellekten veremiyor mu
    const w = vm.createContext({ console, URL, WeakMap, setTimeout });
    vm.runInContext(`globalThis.self = globalThis; globalThis.navigator = { onLine: true };
      globalThis.__l = []; globalThis.addEventListener = function (t, fn) { __l.push(fn); };`, w);
    vm.runInContext(sw, w, { filename: 'sw.js' });
    assert.strictEqual(vm.runInContext('new Date(Date.UTC(2026, 0, 15)).getTimezoneOffset()', w), -540);
    assert.strictEqual(vm.runInContext(`var stopped = 0;
      __l[0]({ request: { destination: 'worker' }, stopImmediatePropagation: function () { stopped++; } });
      __l[0]({ request: { destination: 'image' }, stopImmediatePropagation: function () { stopped++; } });
      stopped`, w), 1);
  }

  // 22. "Site bozuldu mu": worker yamasi kapatilan site acilis kuralinda 'nw'
  // isaretli ayri kuralla; motorda yalniz o sitede katman kapali.
  {
    const E = require('../extension/core/engine.js');
    const c = cfg({ timeZone: 'Asia/Tokyo', challengeReal: false, siteFixes: { 'x.com': ['workers', 'ip'] } });
    sync(c);
    const rules = plain(ruleCall(8).addRules);
    assert.deepStrictEqual(rules.map(r => r.id), [8, 10]);
    assert.ok(rules[0].condition.excludedRequestDomains.indexOf('x.com') >= 0);
    assert.deepStrictEqual(rules[1].condition.requestDomains, ['x.com']);
    assert.ok(/\|nw"$/.test(rules[1].action.responseHeaders[0].value));
    sync(cfg({ timeZone: 'Asia/Tokyo', siteMode: 'only', siteList: ['a.com'], siteFixes: { 'x.com': ['workers'] } }));
    assert.deepStrictEqual(plain(ruleCall(8).addRules).map(r => r.id), [8], 'listede olmayan siteye deger gitmemeli');
    const here = E.applyFixes(c, 'https://www.x.com');
    assert.strictEqual(here.workerPatch, false);
    assert.strictEqual(here.ipGeo, false);
    assert.strictEqual(E.applyFixes(c, 'https://y.com'), c, 'baska sitede ayar aynen');
    // Ice aktarilan dosyadan gelen miras adlar katman sayilmaz
    const inherited = cfg({ siteFixes: { 'x.com': ['constructor', '__proto__', 'toString'] } });
    assert.strictEqual(E.applyFixes(inherited, 'https://x.com'), inherited, 'miras adlar katman sayilmamali');
  }

  console.log('background: 22 kontrol gecti');
})().catch(e => { console.error(e.message); process.exit(1); });
