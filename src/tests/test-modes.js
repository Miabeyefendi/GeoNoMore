// Dil kipi, bot kontrolu muafiyeti ve "bu sitede durdur".
// Olculen gercek: Turkiye IP'sinde Felemenkce tarayici (uzantili ya da gercek)
// Cloudflare Turnstile'de takiliyor; gercek dil ya da muafiyet geciriyor.
//   node src/tests/test-modes.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'extension');
const E = require(path.join(SRC, 'core', 'engine.js'));
let n = 0;
const check = (name, fn) => { try { fn(); n++; } catch (e) { console.log('KIRMIZI  ' + name + ': ' + e.message.split('\n')[0]); process.exitCode = 1; } };

const CFG = { enabled: true, siteMode: 'all', siteList: [], lat: 52.37, lon: 4.9, timeZone: 'Europe/Amsterdam', locale: 'nl-NL', country: 'NL' };

check('Cloudflare kutusu varsayilan olarak gercek degerleri gorur', () => {
  assert.strictEqual(E.activeFor(CFG, 'https://challenges.cloudflare.com'), false);
  assert.strictEqual(E.activeFor(CFG, 'https://keepa.com'), true);
  assert.strictEqual(E.activeFor(CFG, 'https://cloudflare.com'), true, 'yalniz kutunun adresi');
  assert.strictEqual(E.activeFor(Object.assign({}, CFG, { challengeReal: false }), 'https://challenges.cloudflare.com'), true);
  const only = Object.assign({}, CFG, { siteMode: 'only', siteList: ['cloudflare.com'] });
  assert.strictEqual(E.activeFor(only, 'https://challenges.cloudflare.com'), false);
});

check('durdurulan sitede uzanti calismaz, alt alanlari dahil', () => {
  const c = Object.assign({}, CFG, { pausedSites: ['bol.com'] });
  assert.strictEqual(E.activeFor(c, 'https://www.bol.com'), false);
  assert.strictEqual(E.activeFor(c, 'https://login.bol.com'), false);
  assert.strictEqual(E.activeFor(c, 'https://notbol.com'), true);
  assert.strictEqual(E.activeFor(Object.assign({}, c, { siteMode: 'only', siteList: ['bol.com'] }), 'https://bol.com'), false);
});

check('Ingilizce kipi: zamanlama dili ezmez, site kurali ezer', () => {
  const c = Object.assign({}, CFG, { localeMode: 'en', schedule: { on: true, offset: 0, entries: [{ preset: 'P', days: [0, 1, 2, 3, 4, 5, 6], time: '00:00' }] }, presets: { P: { locale: 'fr-FR' } } });
  assert.strictEqual(E.resolve(c, Date.now(), 'https://a.com').locale, 'en-US');
  c.siteProfiles = [{ pattern: 'a.com', locale: 'de-DE' }];
  assert.strictEqual(E.resolve(c, Date.now(), 'https://a.com').locale, 'de-DE');
});

// store.js: yeni kurulumda gercek dil, eski kayitlar oldugu gibi
function storeWith(stored) {
  const ctx = vm.createContext({ chrome: { storage: { local: { get: (k, cb) => cb(stored ? { config: stored } : {}), set() {} } } } });
  vm.runInContext(fs.readFileSync(path.join(SRC, 'core', 'store.js'), 'utf8'), ctx);
  let out; ctx.__cb = c => { out = c; };
  vm.runInContext('gnmGet(__cb)', ctx);
  return out;
}
check('yeni kurulum: gercek dil', () => assert.strictEqual(storeWith(null).localeMode, 'real'));
check('eski kayit degismez', () => {
  assert.strictEqual(storeWith({ localeAuto: true, locale: 'nl-NL' }).localeMode, 'place');
  assert.strictEqual(storeWith({ localeAuto: false, locale: 'de-DE' }).localeMode, 'custom');
  assert.strictEqual(storeWith({ localeMode: 'en' }).localeMode, 'en');
});

if (!process.exitCode) console.log('modes: ' + n + ' kontrol gecti');
else console.log('modes: ' + n + ' gecti, kirmizi var');
