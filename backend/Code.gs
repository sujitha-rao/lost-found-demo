/**
 * Lost & Found Concierge — Apps Script backend for a Retell AI chat agent.
 * Actions (query param ?action=...): search | verify | log
 * Auth: ?key=SECRET on every Retell function URL.
 * Run setup() once to create sheets + sample data.
 */
const SECRET = 'CHANGE_ME_TO_A_LONG_RANDOM_STRING';   // set your own; never commit the real value
const MAX_FAILS = 3;          // failed verifications before an item is locked
const MATCH_THRESHOLD = 45;   // 0-100

// ---------- Router ----------
function doPost(e) {
  try {
    if ((e.parameter.key || '') !== SECRET) return json_({ error: 'unauthorized' });
    const body = JSON.parse((e.postData && e.postData.contents) || '{}');
    const args = body.args || body;                       // works with "args only" on or off
    console.log('action=' + (e.parameter.action || '-') + ' event=' + (body.event || '-') + ' ' + JSON.stringify(body).slice(0, 400));
    const session = (body.chat && body.chat.chat_id) || (body.call && (body.call.call_id || body.call.chat_id)) || '';
    if (body.event) return json_(handleWebhook_(body));   // Retell webhook (chat_analyzed)
    switch (e.parameter.action) {
      case 'search': return json_(searchItems_(args));
      case 'verify': return json_(verifyOwnership_(args));
      case 'log':    return json_(logCase_(args, session));
      case 'webhook': return json_(handleWebhook_(body));
      default:       return json_({ error: 'unknown action' });
    }
  } catch (err) {
    return json_({ error: String(err) });
  }
}
function doGet() { return json_({ ok: true, service: 'lost-found-concierge' }); }

// ---------- Search (fuzzy match) ----------
function searchItems_(a) {
  const q = {
    category: canonCategory_(a.item_type) || canonCategory_(a.description),   // item_type first so description words don't override
    color: canonColor_(a.color || a.description || ''),
    location: tokens_(a.location || ''),
    date: parseDate_(a.date_lost),
    words: tokens_([a.item_type, a.brand, a.description].join(' '))
  };
  const items = rows_('FoundItems').filter(r => String(r.status).toLowerCase() === 'unclaimed');
  const scored = items.map(it => ({ it, s: score_(q, it) }))
    .filter(x => x.s >= MATCH_THRESHOLD)
    .sort((x, y) => y.s - x.s)
    .slice(0, 3);

  if (!scored.length) return { match_count: 0, message: 'No matching items found.' };
  // Only public fields leave the server — never details or answers.
  return {
    match_count: scored.length,
    matches: scored.map(x => ({
      item_id: x.it.item_id,
      match_score: x.s,
      category: x.it.category,
      color: x.it.color,
      brand: x.it.brand || '',
      location_found: x.it.location_found,
      date_found: fmtDate_(x.it.date_found),
      verification_question: x.it.verification_question
    }))
  };
}

function score_(q, it) {
  let s = 0;
  // Category (40)
  if (q.category && q.category === canonCategory_(it.category)) s += 40;
  // Color (15)
  if (q.color && q.color === canonColor_(it.color)) s += 15;
  // Location (15)
  s += 15 * overlap_(q.location, tokens_(it.location_found));
  // Date proximity (15) — item must be found on/after loss date
  if (q.date) {
    const d = Math.round((parseDate_(it.date_found) - q.date) / 86400000);
    s += d < -1 ? 0 : d <= 0 ? 15 : d === 1 ? 12 : d <= 3 ? 8 : d <= 7 ? 4 : 0;
  } else s += 5;
  // Keywords incl. hidden details (15) — used for ranking only, never returned
  s += 15 * overlap_(q.words, tokens_([it.brand, it.description].join(' ')));
  return Math.round(s);
}

// ---------- Verify ownership ----------
function verifyOwnership_(a) {
  const sh = SpreadsheetApp.getActive().getSheetByName('FoundItems');
  const item = rows_('FoundItems').find(r => String(r.item_id) === String(a.item_id));
  if (!item) return { verified: false, status: 'not_found' };
  if (String(item.status) !== 'unclaimed') return { verified: false, status: 'unavailable' };

  const props = PropertiesService.getScriptProperties();
  const key = 'fails_' + item.item_id;
  const fails = Number(props.getProperty(key) || 0);
  if (fails >= MAX_FAILS) return { verified: false, status: 'locked' };

  const ok = answerMatches_(a.answer, item.verification_answer);
  if (ok) {
    const code = 'LF-' + Math.random().toString(36).slice(2, 8).toUpperCase();
    setCell_(sh, item._row, 'status', 'verified_pending_pickup');
    setCell_(sh, item._row, 'claim_code', code);
    props.deleteProperty(key);
    return { verified: true, status: 'verified', claim_code: code };
  }
  const n = fails + 1;
  props.setProperty(key, String(n));
  if (n >= MAX_FAILS) setCell_(sh, item._row, 'status', 'locked_review');
  return { verified: false, status: n >= MAX_FAILS ? 'locked' : 'retry', attempts_left: Math.max(0, MAX_FAILS - n) };
}

// Accepts alternatives separated by "|"; passes if >=60% of expected keywords appear.
function answerMatches_(given, expected) {
  const g = tokens_(given || '');
  return String(expected || '').split('|').some(alt => {
    const e = tokens_(alt);
    if (!e.length) return false;
    const hit = e.filter(t => g.includes(t) || g.some(x => x.length > 3 && (x.startsWith(t) || t.startsWith(x)))).length;
    return hit / e.length >= 0.6;
  });
}

// ---------- Log case ----------
function logCase_(a, session) {
  const id = 'CASE-' + Utilities.formatDate(new Date(), 'America/New_York', 'yyMMdd') + '-' +
             Math.random().toString(36).slice(2, 6).toUpperCase();
  SpreadsheetApp.getActive().getSheetByName('Cases').appendRow([
    id, new Date(), session, a.user_name || '', a.email || '', a.item_summary || '',
    a.matched_item_id || '', a.match_score || '', a.verified === true || a.verified === 'true',
    a.claim_code || '', a.pickup_time || '', a.outcome || 'unknown'
  ]);
  return { case_id: id, logged: true };
}

// ---------- Retell webhook: write post-chat analysis into Cases ----------
function handleWebhook_(body) {
  if (body.event !== 'chat_analyzed' && body.event !== 'call_analyzed') return { ignored: body.event };
  const c = body.chat || body.call || {};
  const id = c.chat_id || c.call_id || '';
  const an = c.chat_analysis || c.call_analysis || {};
  const cad = an.custom_analysis_data || {};
  const vals = {
    summary: an.chat_summary || an.call_summary || '',
    sentiment: an.user_sentiment || '',
    successful: an.chat_successful !== undefined ? an.chat_successful : (an.call_successful !== undefined ? an.call_successful : ''),
    frustrated: cad.user_frustrated !== undefined ? cad.user_frustrated : (cad.frustrated !== undefined ? cad.frustrated : ''),
    item_category: cad.item_category || ''
  };
  const sh = SpreadsheetApp.getActive().getSheetByName('Cases');
  const row = id ? rows_('Cases').reverse().find(r => String(r.session_id) === String(id)) : null;
  let r = row ? row._row : null;
  if (!r) {                                   // no case logged for this chat: add a row
    sh.appendRow(['', new Date(), id]);
    r = sh.getLastRow();
  }
  Object.keys(vals).forEach(k => { try { setCell_(sh, r, k, vals[k]); } catch (e) {} });
  return { updated: true, row: r };
}

// ---------- Normalizers ----------
const CATEGORIES = {
  phone: ['phone', 'iphone', 'cellphone', 'cell', 'mobile', 'smartphone', 'android', 'pixel', 'galaxy', 'samsung', 'oneplus', 'motorola', 'handset'],
  bag: ['bag', 'backpack', 'purse', 'handbag', 'tote', 'duffel', 'duffle', 'luggage', 'suitcase', 'rucksack', 'knapsack', 'satchel', 'briefcase', 'messenger', 'carryon', 'carry', 'pouch', 'sling', 'fannypack', 'clutch'],
  wallet: ['wallet', 'billfold', 'cardholder', 'cardcase', 'moneyclip', 'coinpurse'],
  headphones: ['headphones', 'headphone', 'earbuds', 'earbud', 'buds', 'airpods', 'airpod', 'earphones', 'earphone', 'headset', 'beats', 'bose', 'earpods', 'iems'],
  laptop: ['laptop', 'macbook', 'notebook', 'chromebook', 'thinkpad', 'ultrabook', 'computer', 'pc', 'surface', 'tablet', 'ipad'],
  keys: ['keys', 'key', 'keychain', 'keyring', 'fob', 'keycard', 'lanyard'],
  clothing: ['clothing', 'clothes', 'jacket', 'coat', 'hoodie', 'sweater', 'sweatshirt', 'cardigan', 'blazer', 'vest', 'parka', 'windbreaker', 'raincoat', 'scarf', 'shawl', 'hat', 'cap', 'beanie', 'gloves', 'glove', 'mittens', 'shirt', 'tshirt', 'pullover', 'fleece'],
  eyewear: ['eyewear', 'glasses', 'sunglasses', 'spectacles', 'eyeglasses', 'specs', 'shades', 'sunnies', 'readers', 'goggles', 'frames', 'raybans', 'rayban'],
  bottle: ['bottle', 'flask', 'tumbler', 'hydroflask', 'thermos', 'canteen', 'mug', 'yeti', 'stanley', 'nalgene', 'sipper'],
  document: ['document', 'documents', 'id', 'passport', 'license', 'licence', 'badge', 'buzzcard', 'visa', 'greencard', 'identification', 'permit', 'certificate', 'papers', 'boardingpass'],
  umbrella: ['umbrella', 'brolly', 'parasol'],
  watch: ['watch', 'smartwatch', 'applewatch', 'fitbit', 'garmin', 'wristwatch', 'timepiece', 'tracker']
};
const COLORS = {
  black: ['black'], white: ['white', 'ivory', 'cream'], gray: ['gray', 'grey', 'silver', 'charcoal'],
  blue: ['blue', 'navy', 'teal'], red: ['red', 'maroon', 'burgundy'], green: ['green', 'olive'],
  brown: ['brown', 'tan', 'beige', 'khaki'], pink: ['pink', 'rose'], yellow: ['yellow', 'gold'],
  purple: ['purple', 'violet'], orange: ['orange']
};
const STOP = new Set('a an the my i it is was with and or of on in at to near by for from some its this that lost left'.split(' '));

function canonCategory_(t) { return canon_(t, CATEGORIES); }
function canonColor_(t) { return canon_(t, COLORS); }
function canon_(text, map) {
  const t1 = tokens_(text);
  const toks = t1.concat(t1.slice(1).map((x, i) => t1[i] + x));   // also try joined pairs: "ray ban" -> "rayban"
  const st = w => w.replace(/s$/, '');
  for (const k in map) if (toks.some(x => x === st(k) || map[k].some(w => st(w) === x))) return k;
  return '';
}
function tokens_(t) {
  return String(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/([a-z])(\d)/g, '$1 $2').split(/\s+/)
    .filter(x => x && !STOP.has(x)).map(x => x.replace(/s$/, '')).filter(Boolean);
}
function overlap_(a, b) {
  if (!a.length || !b.length) return 0;
  const B = new Set(b);
  return a.filter(x => B.has(x)).length / Math.min(a.length, B.size);
}
function parseDate_(v) {
  if (!v) return null;
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);           // YYYY-MM-DD as local date (avoid UTC shift)
  const d = v instanceof Date ? v : m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(String(v));
  return isNaN(d) ? null : new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
function fmtDate_(v) { const d = parseDate_(v); return d ? Utilities.formatDate(d, 'America/New_York', 'yyyy-MM-dd') : ''; }

// ---------- Sheet helpers ----------
function rows_(name) {
  const v = SpreadsheetApp.getActive().getSheetByName(name).getDataRange().getValues();
  const h = v.shift();
  return v.map((r, i) => { const o = { _row: i + 2 }; h.forEach((k, j) => o[k] = r[j]); return o; });
}
function setCell_(sh, row, col, val) {
  const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.getRange(row, h.indexOf(col) + 1).setValue(val);
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// ---------- One-time setup ----------
function setup() {
  PropertiesService.getScriptProperties().deleteAllProperties();   // reset failed-attempt counters
  const ss = SpreadsheetApp.getActive();
  const mk = (n, h) => { let s = ss.getSheetByName(n); if (s) s.clear(); else s = ss.insertSheet(n); s.appendRow(h); s.setFrozenRows(1); return s; };
  const items = mk('FoundItems', ['item_id', 'category', 'color', 'brand', 'description', 'location_found',
    'date_found', 'verification_question', 'verification_answer', 'status', 'claim_code']);
  mk('Cases', ['case_id', 'timestamp', 'session_id', 'user_name', 'email', 'item_summary', 'matched_item_id',
    'match_score', 'verified', 'claim_code', 'pickup_time', 'outcome', 'summary', 'sentiment', 'successful', 'frustrated', 'item_category']);

  const t = new Date(), day = n => new Date(t.getFullYear(), t.getMonth(), t.getDate() - n);
  [
    ['F1001', 'phone', 'black', 'Apple', 'iPhone 15 in clear case, cracked corner', 'Concourse B Gate 12', day(1), 'What is on your lock screen wallpaper?', 'golden retriever|dog', 'unclaimed'],
    ['F1002', 'phone', 'blue', 'Samsung', 'Galaxy S24 with wallet case', 'Food court Concourse A', day(2), 'What card or item is inside the case?', 'library card|student id', 'unclaimed'],
    ['F1003', 'bag', 'gray', 'North Face', 'Backpack with laptop sleeve', 'Baggage claim carousel 4', day(1), 'Name one item in the front pocket.', 'charger|phone charger|usb cable', 'unclaimed'],
    ['F1004', 'wallet', 'brown', 'Fossil', 'Leather bifold wallet', 'Security checkpoint South', day(0), 'What is the first name on the ID inside?', 'priya', 'unclaimed'],
    ['F1005', 'headphones', 'white', 'Apple', 'AirPods Pro in case with sticker', 'Plane Train station T', day(3), 'What sticker is on the case?', 'cat|black cat', 'unclaimed'],
    ['F1006', 'laptop', 'gray', 'Apple', 'MacBook Air 13 inch', 'Concourse C Gate 5 lounge', day(2), 'Describe the sticker on the lid.', 'nasa|nasa logo', 'unclaimed'],
    ['F1007', 'keys', 'red', '', 'Key ring with 3 keys and Toyota fob', 'Rental car center shuttle', day(1), 'What keychain charm is attached?', 'eiffel tower|paris', 'unclaimed'],
    ['F1008', 'clothing', 'green', 'Patagonia', 'Olive rain jacket, size M', 'Concourse B Gate 20', day(4), 'What is in the left pocket?', 'boarding pass|receipt', 'unclaimed'],
    ['F1009', 'eyewear', 'black', 'Ray-Ban', 'Sunglasses in brown case', 'Concourse D restroom', day(1), 'What color is the case?', 'brown', 'unclaimed'],
    ['F1010', 'bottle', 'pink', 'Hydro Flask', '32oz bottle with dents', 'Gate A3 seating', day(0), 'What is written or stuck on the bottle?', 'yoga|namaste', 'unclaimed'],
    ['F1011', 'document', 'blue', '', 'US passport', 'International terminal F check-in', day(1), 'What is your date of birth?', 'march 3 1990|1990 03 03', 'unclaimed'],
    ['F1012', 'watch', 'black', 'Garmin', 'Forerunner smartwatch', 'Concourse E Gate 8', day(2), 'What is the watch face showing?', 'step|steps|step count', 'unclaimed'],
    ['F1013', 'phone', 'black', 'Google', 'Pixel 8 no case', 'Concourse B Gate 15', day(5), 'What is the lock screen photo?', 'beach|ocean', 'unclaimed'],
    ['F1014', 'umbrella', 'black', 'Totes', 'Compact umbrella', 'MARTA airport station', day(1), 'What pattern is inside the canopy?', 'polka dot|dots', 'unclaimed']
  ].forEach(r => items.appendRow(r.concat([''])));
}

// Quick local test: Run > testSearch, check Logs
function testSearch() {
  Logger.log(JSON.stringify(searchItems_({ item_type: 'iphone', color: 'black', location: 'gate B12', date_lost: fmtDate_(new Date(Date.now() - 86400000)), description: 'clear case' }), null, 2));
}