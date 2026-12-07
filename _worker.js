// Deal Radar server for Cloudflare Pages.
// Handles /api/* and serves every other file (index.html, app.js, pictures) as-is.
//   /api/steam-specials  Steam games on sale, straight from Steam, in the visitor's country
//   /api/steam-prices    current Steam prices for a list of games, in the visitor's country
//   /api/epic-free       Epic Games Store free games, now and coming up
//   /api/ask             AI briefing and questions (needs ANTHROPIC_API_KEY; off without it)
//   /api/rating          visitor star ratings (needs a D1 database connected as DB)
//   /api/news            gaming news with pictures: news sites plus official Steam game update posts
//   /api/ps-deals        PlayStation Store deals for the UAE, Saudi Arabia or the US
//   /api/ps-search       search the whole PlayStation Store by name (sale or not)
//   /api/scores          Deal Dash top 3 leaderboard (same D1 database as ratings)

const SECURITY_HEADERS = {
  // What the browser may load: our own files, Google Fonts, game pictures over https,
  // and deal data from CheapShark. Nothing else.
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' https: data:; connect-src 'self' https://www.cheapshark.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; upgrade-insecure-requests",
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()'
};

const json = (data, status = 200, cache = 'private, max-age=900') =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache } });

// The visitor's country, as Cloudflare sees it (?cc= overrides, for testing).
function country(request, url) {
  const cc = (url.searchParams.get('cc') || '').toLowerCase();
  if (/^[a-z]{2}$/.test(cc)) return cc;
  return String(request.cf?.country || 'US').toLowerCase();
}

const decode = s => String(s || '')
  .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

const num = s => {
  const m = String(s || '').replace(/,/g, '').match(/\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : 0;
};

// ---------- /api/steam-specials ----------
// ?start=0&count=100 pages through Steam's sale list; ?term=red%20dead searches by name.
async function steamSpecials(request, url, ctx) {
  const start = Math.min(Math.max(parseInt(url.searchParams.get('start') || '0', 10) || 0, 0), 20000);
  const term = (url.searchParams.get('term') || '').slice(0, 80);
  const cc = country(request, url);
  const PAGE_ROWS = 50; // Steam answers at most about 50 rows per request

  // Kept for 15 minutes per country and page, so most visitors get it instantly.
  const cache = caches.default;
  const key = new Request(`https://deal-radar.internal/api/steam-specials-v2/${cc}/${start}/${encodeURIComponent(term.toLowerCase())}`);
  const hit = await cache.match(key);
  if (hit) return hit;

  const pageUrl = from => 'https://store.steampowered.com/search/results/?specials=1&infinite=1&l=english'
    + `&cc=${cc}&start=${from}&count=${PAGE_ROWS}` + (term ? `&term=${encodeURIComponent(term)}` : '');
  // Four pages at once (one for a search) instead of one after another.
  const offsets = term ? [start] : [0, 1, 2, 3].map(i => start + i * PAGE_ROWS);

  try {
    const pages = await Promise.all(offsets.map(async from => {
      const r = await fetch(pageUrl(from), { headers: { 'accept-language': 'en' } });
      if (!r.ok) return null;
      return r.json();
    }));
    if (!pages[0]) throw new Error('steam');
    const items = [], seen = new Set();
    let total = 0, next = start;
    for (const data of pages) {
      if (!data) break;
      total = Number(data.total_count) || total;
      const rows = String(data.results_html || '').split(/<a\s+href="/).slice(1);
      if (!rows.length) break;
      next += rows.length;
      for (const row of rows) {
        const appId = (row.match(/data-ds-appid="([^"]*)"/) || [])[1] || '';
        if (!/^\d+$/.test(appId) || seen.has(appId)) continue; // skip bundles, packages and repeats
        const title = decode((row.match(/class="title"[^>]*>([^<]*)</) || [])[1]);
        const pct = num((row.match(/class="discount_pct"[^>]*>\s*-?(\d+)\s*%/) || [])[1] || (row.match(/data-discount="(\d+)"/) || [])[1]);
        const normalText = decode((row.match(/class="discount_original_price"[^>]*>([^<]*)</) || [])[1]);
        const saleText = decode((row.match(/class="discount_final_price"[^>]*>([^<]*)</) || [])[1]);
        const cents = (row.match(/data-price-final="(\d+)"/) || [])[1];
        if (!title || !pct || !saleText) continue;
        seen.add(appId);
        const tip = decode((row.match(/data-tooltip-html="([^"]*)"/) || [])[1]);
        // Steam's own picture for this game (newer games keep their pictures in a different place).
        const capsule = decode((row.match(/<img[^>]*\ssrc="(https:\/\/[^"]+)"/) || [])[1]);
        const rev = tip.match(/(\d+)% of the ([\d,]+) user reviews/);
        items.push({
          appId, title, pct,
          sale: cents ? Number(cents) / 100 : num(saleText),
          normal: num(normalText),
          saleText,
          normalText: normalText || saleText,
          reviewText: tip.split('<br>')[0] || '',
          steamPct: rev ? Number(rev[1]) : 0,
          count: rev ? Number(rev[2].replace(/,/g, '')) : 0,
          capsule
        });
      }
      if (rows.length < PAGE_ROWS / 2) break; // reached the end of Steam's list
    }
    const res = json({ cc, total, start, next, items }, 200, 'public, max-age=900');
    ctx?.waitUntil?.(cache.put(key, res.clone()));
    return res;
  } catch {
    return json({ cc, total: 0, start, next: start, items: [] }, 502, 'no-store');
  }
}

// ---------- /api/steam-prices ----------
async function steamPrices(request, url) {
  const ids = (url.searchParams.get('ids') || '').split(',').filter(x => /^\d+$/.test(x)).slice(0, 100);
  const cc = country(request, url);
  if (!ids.length) return json({ cc, prices: {} });
  try {
    const r = await fetch(`https://store.steampowered.com/api/appdetails?appids=${ids.join(',')}&cc=${cc}&filters=price_overview`);
    if (!r.ok) throw new Error('steam ' + r.status);
    const data = await r.json();
    const prices = {};
    for (const id of ids) {
      const p = data?.[id]?.success ? data[id].data?.price_overview : null;
      if (!p) continue;
      prices[id] = {
        final: p.final / 100,
        initial: p.initial / 100,
        pct: p.discount_percent,
        text: p.final_formatted,
        initialText: p.initial_formatted || p.final_formatted,
        currency: p.currency
      };
    }
    return json({ cc, prices });
  } catch {
    return json({ cc, prices: {} }, 502, 'no-store');
  }
}

// ---------- /api/epic-free ----------
async function epicFree() {
  try {
    const r = await fetch('https://store-site-backend-static-ipv4.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=US&allowCountries=US');
    if (!r.ok) throw new Error('epic ' + r.status);
    const data = await r.json();
    const items = data?.data?.Catalog?.searchStore?.elements ?? [];
    const out = [];
    for (const g of items) {
      const cur = g.promotions?.promotionalOffers?.[0]?.promotionalOffers?.find(o => o.discountSetting?.discountPercentage === 0);
      const next = g.promotions?.upcomingPromotionalOffers?.[0]?.promotionalOffers?.find(o => o.discountSetting?.discountPercentage === 0);
      const offer = cur || next;
      if (!offer) continue;
      const slug = g.catalogNs?.mappings?.[0]?.pageSlug || g.offerMappings?.[0]?.pageSlug || g.productSlug;
      const img = (g.keyImages || []).find(k => k.type === 'OfferImageWide') || (g.keyImages || []).find(k => k.type === 'Thumbnail') || (g.keyImages || [])[0];
      out.push({
        title: g.title,
        status: cur ? 'now' : 'soon',
        start: offer.startDate,
        end: offer.endDate,
        img: img?.url || '',
        url: slug ? `https://store.epicgames.com/en-US/p/${slug}` : 'https://store.epicgames.com/en-US/free-games'
      });
    }
    out.sort((a, b) => (a.status === b.status ? 0 : a.status === 'now' ? -1 : 1));
    return json(out, 200, 'public, max-age=1800');
  } catch {
    return json([], 502, 'no-store');
  }
}

// ---------- /api/ask ----------
const MODEL = 'claude-haiku-5-5';

// Limits that keep the AI cheap and stop anyone from running up the bill.
const AI_BRIEF_MINUTES = 30;        // one shared briefing per country, refreshed every 30 minutes
const AI_QUESTIONS_PER_VISITOR = 15; // questions per visitor per day
const AI_CALLS_PER_DAY = 600;       // all AI calls for the whole site per day (briefings + questions)

async function aiUsage(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS ai_usage (
    day TEXT NOT NULL, visitor TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, visitor))`).run();
}

// Claude Haiku 5.5 thinks before answering by default, and that thinking counts toward max_tokens.
// Deal questions are simple, so thinking is turned off and effort kept low: faster, cheaper, and the
// whole token budget goes to the answer. An empty answer or a refusal counts as a failure.
async function askClaude(key, prompt) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 1024,
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
      messages: [{ role: 'user', content: prompt }]
    })
  });
  if (!r.ok) throw new Error('upstream ' + r.status);
  const data = await r.json();
  if (data.stop_reason === 'refusal') throw new Error('refusal');
  const text = (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('').trim();
  if (!text) throw new Error('empty');
  return text;
}

async function ask(request, url, env, ctx) {
  const key = env.ANTHROPIC_API_KEY;
  if (!key) return json({ error: 'AI not configured' }, 501, 'no-store');
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405, 'no-store');
  // Only this site's own page may use the AI.
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return json({ error: 'forbidden' }, 403, 'no-store');

  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400, 'no-store'); }
  const isQuestion = body.mode === 'question';
  const deals = String(body.deals || '').slice(0, 12000);
  const question = String(body.question || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (isQuestion && question.length < 2) return json({ error: 'empty question' }, 400, 'no-store');
  const today = new Date().toISOString().slice(0, 10);
  const country = String(request.cf?.country || 'XX').toUpperCase();

  // Briefings are shared: everyone in the same country gets the same one for 30 minutes.
  const cache = caches.default;
  const slot = Math.floor(Date.now() / (AI_BRIEF_MINUTES * 60000));
  const briefKey = new Request(`https://deal-radar.internal/api/brief-v3/${country}/${slot}`);
  if (!isQuestion) {
    const hit = await cache.match(briefKey);
    if (hit) return hit;
  }

  // Daily limits, counted in the ratings database.
  const db = env.DB;
  const who = await visitorId(request);
  if (db) {
    try {
      await aiUsage(db);
      const total = await db.prepare('SELECT COALESCE(SUM(calls), 0) AS n FROM ai_usage WHERE day = ?1').bind(today).first();
      if (Number(total?.n) >= AI_CALLS_PER_DAY) return json({ error: 'site_limit' }, 429, 'no-store');
      if (isQuestion) {
        const mine = await db.prepare('SELECT calls FROM ai_usage WHERE day = ?1 AND visitor = ?2').bind(today, who).first();
        if (Number(mine?.calls) >= AI_QUESTIONS_PER_VISITOR) return json({ error: 'visitor_limit', limit: AI_QUESTIONS_PER_VISITOR }, 429, 'no-store');
      }
    } catch {}
  }

  // SAIF is the site's assistant: friendly, short answers, only about the deals on the page.
  const persona = 'You are SAIF, the friendly deals assistant on Deal Radar, a website that lists game deals on Steam, PlayStation, Epic Games and Battle.net. If someone asks who you are, say you are SAIF, Deal Radar\'s assistant.';
  const prompt = isQuestion
    ? `Today is ${today}. ${persona} Answer the visitor's question using ONLY the deals listed below. Be brief (under 120 words), plain text, no markdown. If nothing fits, say so honestly. If the question has nothing to do with games or deals, politely steer back to deals. Answer in the same language the visitor writes in (Arabic or English, including Jordanian Arabic).\n\nDEALS:\n${deals}\n\nQUESTION: ${question}`
    : `Today is ${today}. ${persona} Using ONLY the deals below, write today's briefing in EXACTLY this plain-text format, with no markdown and nothing else:
Line 1: one short, friendly sentence (under 18 words) introducing today's picks.
Then 4 to 6 lines, one deal per line, each exactly: - Game title | Store | Price | Discount | Why it's worth it
Rules: copy the game title, store and price exactly as listed. Discount looks like "90% off", or "Free" for free games. "Why it's worth it" is under 9 words. Put any free game first, with its end date in the why part. Pick a mix of the best-reviewed and the biggest bargains.\n\nDEALS:\n${deals}`;

  let text;
  try { text = await askClaude(key, prompt); }
  catch { return json({ error: 'failed' }, 502, 'no-store'); }

  if (db) {
    try {
      await db.prepare(`INSERT INTO ai_usage (day, visitor, calls) VALUES (?1, ?2, 1)
        ON CONFLICT(day, visitor) DO UPDATE SET calls = calls + 1`).bind(today, isQuestion ? who : 'briefing').run();
      // Keep usage counts for 30 days only (promised in privacy.html).
      if (!isQuestion) {
        const cutoff = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
        await db.prepare('DELETE FROM ai_usage WHERE day < ?1').bind(cutoff).run();
      }
    } catch {}
  }

  if (!isQuestion) {
    const res = json({ text }, 200, `public, max-age=${AI_BRIEF_MINUTES * 60}`);
    ctx?.waitUntil?.(cache.put(briefKey, res.clone()));
    return res;
  }
  return json({ text }, 200, 'no-store');
}

// ---------- /api/rating ----------
// Visitor ratings, kept in a Cloudflare D1 database connected to this project as "DB".
// GET returns the average; POST {stars: 1-5, comment} saves one rating per visitor
// (a second rating from the same visitor replaces the first).
// Only a scrambled fingerprint of the visitor's address is stored, never the address itself.
let tableReady = false;

async function ensureTable(db) {
  if (tableReady) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS ratings (
    visitor TEXT PRIMARY KEY,
    stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    comment TEXT NOT NULL DEFAULT '',
    country TEXT NOT NULL DEFAULT '',
    created TEXT NOT NULL,
    updated TEXT NOT NULL
  )`).run();
  tableReady = true;
}

async function visitorId(request) {
  const ip = request.headers.get('cf-connecting-ip') || '';
  const ua = request.headers.get('user-agent') || '';
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('deal-radar|' + ip + '|' + ua));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

async function ratingSummary(db) {
  const row = await db.prepare('SELECT COUNT(*) AS count, AVG(stars) AS avg FROM ratings').first();
  const count = Number(row?.count) || 0;
  return { count, avg: count ? Math.round(Number(row.avg) * 10) / 10 : 0 };
}

async function rating(request, url, env) {
  const db = env.DB;
  if (!db) return json({ error: 'ratings not set up' }, 503, 'no-store');
  try {
    await ensureTable(db);
    if (request.method === 'GET') return json(await ratingSummary(db), 200, 'public, max-age=60');
    if (request.method !== 'POST') return json({ error: 'GET or POST only' }, 405, 'no-store');

    // Only accept ratings sent from this site's own page.
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'forbidden' }, 403, 'no-store');

    let body;
    try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400, 'no-store'); }
    const stars = Number(body.stars);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) return json({ error: 'stars must be 1 to 5' }, 400, 'no-store');
    const comment = String(body.comment || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    const now = new Date().toISOString();
    const who = await visitorId(request);
    await db.prepare(`INSERT INTO ratings (visitor, stars, comment, country, created, updated)
      VALUES (?1, ?2, ?3, ?4, ?5, ?5)
      ON CONFLICT(visitor) DO UPDATE SET stars = excluded.stars, comment = excluded.comment,
        country = excluded.country, updated = excluded.updated`)
      .bind(who, stars, comment, String(request.cf?.country || ''), now).run();
    return json(await ratingSummary(db), 200, 'no-store');
  } catch {
    return json({ error: 'failed' }, 500, 'no-store');
  }
}

// ---------- /api/news ----------
// Gaming news with pictures, newest first, from two kinds of sources:
//  1. big news sites' public feeds (IGN, GameSpot, PC Gamer, GamesRadar, VGC, Eurogamer, ...)
//  2. official update posts from the developers of the most-played Steam games right now
//     (mostly free games like CS2, Dota 2, PUBG), plus games pinned below such as ROB RUN.
// Each item links to the full story. The whole list is kept for 15 minutes.
const NEWS_FEEDS = [
  { source: 'IGN', url: 'https://feeds.feedburner.com/ign/games-all' },
  { source: 'GameSpot', url: 'https://www.gamespot.com/feeds/news/' },
  { source: 'PC Gamer', url: 'https://www.pcgamer.com/rss/' },
  { source: 'GamesRadar+', url: 'https://www.gamesradar.com/rss/' },
  { source: 'VGC', url: 'https://www.videogameschronicle.com/feed/' },
  { source: 'Eurogamer', url: 'https://www.eurogamer.net/feed/news' },
  { source: 'Rock Paper Shotgun', url: 'https://www.rockpapershotgun.com/feed/news' },
  { source: 'Kotaku', url: 'https://kotaku.com/rss' }
];
// Steam games whose official update posts always show, even when they're not in the most-played list.
const PINNED_STEAM_GAMES = [{ appid: 4262460, name: 'ROB RUN' }];
const STEAM_TOP_GAMES = 22;        // how many of Steam's most-played games to follow
const STEAM_POSTS_PER_GAME = 2;    // newest official posts per game
const STEAM_POST_MAX_AGE_DAYS = 21;
const NEWS_LIMIT = 240;

const stripCdata = s => String(s || '').replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '');
// Some feeds send their HTML escaped (&lt;p&gt;), so unescape once before removing tags.
const textOf = html => decode(decode(stripCdata(html)).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&#8217;|&rsquo;/g, "'").replace(/&#8216;|&lsquo;/g, "'").replace(/&#822[01];|&[lr]dquo;/g, '"').replace(/&#8211;|&ndash;/g, '-').replace(/&#8212;|&mdash;/g, '-').replace(/&#8230;|&hellip;/g, '...').replace(/\s+/g, ' '));
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i')); return m ? m[1] : ''; };
const attr = (xml, name, a) => { const m = xml.match(new RegExp(`<${name}\\s[^>]*?${a}="([^"]+)"`, 'i')); return m ? decode(m[1]) : ''; };
const shorten = (t, n = 180) => t.length > n ? t.slice(0, n - 3).replace(/\s+\S*$/, '') + '...' : t;
const httpsOnly = u => /^https:\/\//.test(u || '') ? u : '';

function parseFeed(xml, source) {
  const items = xml.split(/<item[\s>]/i).slice(1).slice(0, 40);
  const out = [];
  for (const raw of items) {
    const it = raw.split(/<\/item>/i)[0];
    const title = textOf(tag(it, 'title'));
    const link = textOf(tag(it, 'link')) || attr(it, 'link', 'href');
    if (!title || !/^https:\/\//.test(link)) continue;
    let img = attr(it, 'media:content', 'url') || attr(it, 'media:thumbnail', 'url');
    if (!img) { const enc = it.match(/<enclosure\s[^>]*url="([^"]+)"[^>]*type="image/i); if (enc) img = decode(enc[1]); }
    if (!img) { const m = decode(stripCdata(tag(it, 'description') + tag(it, 'content:encoded'))).match(/<img[^>]+src="([^"]+)"/i); if (m) img = decode(m[1]); }
    const date = new Date(textOf(tag(it, 'pubDate')) || textOf(tag(it, 'dc:date')) || Date.now());
    out.push({ title, link, img: httpsOnly(img), summary: shorten(textOf(tag(it, 'description'))), source, kind: 'news', date: isNaN(date) ? new Date().toISOString() : date.toISOString() });
  }
  return out;
}

// Steam post text uses [b]BBCode[/b], {STEAM_CLAN_IMAGE} links and sometimes HTML.
const CLAN_IMG = 'https://clan.akamai.steamstatic.com/images/';
function steamPostImage(contents) {
  const c = String(contents || '').replace(/\{STEAM_CLAN_IMAGE\}\/?/g, CLAN_IMG);
  const m = c.match(/\[img[^\]]*\bsrc="(https:\/\/[^"]+)"/i) || c.match(/\[img(?:=[^\]]*)?\]\s*(https:\/\/[^\[\s]+?)\s*\[\/img\]/i) || c.match(/<img[^>]+src="(https:\/\/[^"]+)"/i) || c.match(/(https:\/\/clan\.akamai\.steamstatic\.com\/images\/\S+?\.(?:png|jpe?g|gif|webp))/i);
  return m ? m[1] : '';
}
const steamPostText = contents => shorten(decode(String(contents || '')
  .replace(/\[img[^\]]*\][\s\S]*?\[\/img\]/gi, ' ')
  .replace(/\[img[^\]]*\]/gi, ' ')
  .replace(/\{STEAM_CLAN_IMAGE\}[^\s"\]]*/g, ' ')
  .replace(/\[\/?[a-z0-9*]+(?:=[^\]]*)?\]/gi, ' ')
  .replace(/<[^>]*>/g, ' ')
  .replace(/https?:\/\/\S+/g, ' ')).replace(/\s+/g, ' ').replace(/\s+([,.!?;:])/g, '$1').trim());

async function steamGames() {
  // Steam's public most-played chart, then names and pictures for those games in one request.
  let ids = [];
  try {
    const r = await fetch('https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/');
    const d = r.ok ? await r.json() : null;
    ids = (d?.response?.ranks || []).sort((a, b) => a.rank - b.rank).map(x => x.appid).filter(Number.isInteger).slice(0, STEAM_TOP_GAMES);
  } catch {}
  for (const p of PINNED_STEAM_GAMES) if (!ids.includes(p.appid)) ids.push(p.appid);
  const games = ids.map(appid => ({ appid, name: PINNED_STEAM_GAMES.find(p => p.appid === appid)?.name || '', header: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg` }));
  try {
    const input = { ids: ids.map(appid => ({ appid })), context: { language: 'english', country_code: 'US' }, data_request: { include_assets: true } };
    const r = await fetch('https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=' + encodeURIComponent(JSON.stringify(input)));
    const d = r.ok ? await r.json() : null;
    for (const it of d?.response?.store_items || []) {
      const g = games.find(x => x.appid === it.appid);
      if (!g) continue;
      if (it.name) g.name = it.name;
      const fmt = it.assets?.asset_url_format, head = it.assets?.header;
      if (fmt && head) g.header = 'https://shared.akamai.steamstatic.com/store_item_assets/' + fmt.replace('${FILENAME}', head);
    }
  } catch {}
  return games;
}

async function steamUpdates() {
  const games = await steamGames();
  const oldest = Date.now() / 1000 - STEAM_POST_MAX_AGE_DAYS * 86400;
  const lists = await Promise.allSettled(games.map(async g => {
    const r = await fetch(`https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${g.appid}&count=8&feeds=steam_community_announcements`);
    if (!r.ok) throw new Error('steam news ' + r.status);
    const d = await r.json();
    return (d?.appnews?.newsitems || [])
      .filter(n => n.date >= oldest && /^https:\/\//.test(n.url || ''))
      .slice(0, STEAM_POSTS_PER_GAME)
      .map(n => ({
        title: decode(n.title || '').trim(),
        link: n.url,
        img: httpsOnly(steamPostImage(n.contents)) || g.header,
        summary: steamPostText(n.contents),
        source: g.name ? g.name : 'Steam',
        kind: 'update',
        date: new Date(n.date * 1000).toISOString()
      }))
      .filter(n => n.title);
  }));
  return lists.flatMap(l => l.status === 'fulfilled' ? l.value : []);
}

async function news(request, ctx) {
  const cache = caches.default;
  const key = new Request('https://deal-radar.internal/api/news-v2');
  const hit = await cache.match(key);
  if (hit) return hit;
  const results = await Promise.allSettled([
    ...NEWS_FEEDS.map(async f => {
      const r = await fetch(f.url, { headers: { 'user-agent': 'DealRadar/1.0 (+news reader)', accept: 'application/rss+xml, application/xml, text/xml' } });
      if (!r.ok) throw new Error(f.source + ' ' + r.status);
      return parseFeed(await r.text(), f.source);
    }),
    steamUpdates()
  ]);
  const seen = new Set();
  const items = results.flatMap(r => r.status === 'fulfilled' ? r.value : [])
    .filter(n => { const k = n.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, NEWS_LIMIT);
  if (!items.length) return json({ items: [] }, 502, 'no-store');
  const res = json({ updated: new Date().toISOString(), items }, 200, 'public, max-age=900');
  ctx?.waitUntil?.(cache.put(key, res.clone()));
  return res;
}

// ---------- /api/ps-deals ----------
// PlayStation Store deals for one region (ae = UAE, sa = Saudi Arabia, us = USA), read from the
// data the PlayStation Store website itself uses. Not an official API: if Sony blocks or changes it,
// this answers 502 and the page simply hides the PlayStation tab.
const PS_REGIONS = { ae: 'en-ae', sa: 'en-sa', us: 'en-us' };
const PS_DEALS_CATEGORY = '3f772501-f6f8-49b7-abac-874a88ca4897';
const PS_QUERY_HASH = '9845afc0dbaab4965f6563fffc703f588c8e76792000e8610843b8d3ee9c4c09';
const PS_IMAGE_ROLES = ['FOUR_BY_THREE_BANNER', 'LANDSCAPE_BANNER', 'BACKGROUND', 'GAMEHUB_COVER_ART', 'MASTER'];

async function psDeals(request, url, ctx) {
  const region = PS_REGIONS[(url.searchParams.get('region') || 'ae').toLowerCase()] ? (url.searchParams.get('region') || 'ae').toLowerCase() : 'ae';
  const locale = PS_REGIONS[region];
  const offset = Math.min(Math.max(parseInt(url.searchParams.get('offset') || '0', 10) || 0, 0), 5000);
  const size = Math.min(Math.max(parseInt(url.searchParams.get('size') || '60', 10) || 60, 1), 100);

  const cache = caches.default;
  const key = new Request(`https://deal-radar.internal/api/ps-deals-v1/${region}/${offset}/${size}`);
  const hit = await cache.match(key);
  if (hit) return hit;

  const ask = sortBy => {
    const variables = { id: PS_DEALS_CATEGORY, pageArgs: { size, offset }, sortBy, filterBy: [], facetOptions: [] };
    const extensions = { persistedQuery: { version: 1, sha256Hash: PS_QUERY_HASH } };
    const u = 'https://web.np.playstation.com/api/graphql/v1/op?operationName=categoryGridRetrieve'
      + '&variables=' + encodeURIComponent(JSON.stringify(variables))
      + '&extensions=' + encodeURIComponent(JSON.stringify(extensions));
    return fetch(u, { headers: {
      'x-psn-store-locale-override': locale,
      'content-type': 'application/json',
      'accept': 'application/json',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
    } });
  };

  try {
    let r = await ask(null); // the store's own default order
    let data = r.ok ? await r.json() : null;
    if (!data?.data?.categoryGridRetrieve) {
      r = await ask({ name: 'productReleaseDate', isAscending: false });
      data = r.ok ? await r.json() : null;
    }
    const grid = data?.data?.categoryGridRetrieve;
    if (!grid) {
      const why = data?.errors?.[0]?.message || ('status ' + r.status);
      return json({ region, error: 'PlayStation did not answer: ' + why, items: [] }, 502, 'no-store');
    }
    const items = [];
    for (const p of grid.products || []) {
      const price = p.price || {};
      const pct = num(price.discountText);
      if (!p.name || !pct || price.isFree) continue;
      const media = p.media || [];
      const pic = PS_IMAGE_ROLES.map(role => media.find(m => m.role === role && m.type === 'IMAGE')).find(Boolean) || media.find(m => m.type === 'IMAGE');
      items.push({
        id: String(p.id || ''),
        title: p.name,
        pct,
        saleText: price.discountedPrice || '',
        normalText: price.basePrice || '',
        sale: num(price.discountedPrice),
        normal: num(price.basePrice),
        plusOnly: Boolean(price.isTiedToSubscription),
        platforms: (p.platforms || []).join(' / '),
        img: /^https:\/\//.test(pic?.url || '') ? pic.url : '',
        url: `https://store.playstation.com/${locale}/product/${encodeURIComponent(p.id || '')}`
      });
    }
    const info = grid.pageInfo || {};
    const res = json({ region, total: Number(info.totalCount) || items.length, offset, next: offset + (grid.products || []).length, isLast: Boolean(info.isLast), items }, 200, 'public, max-age=1800');
    ctx?.waitUntil?.(cache.put(key, res.clone()));
    return res;
  } catch (e) {
    return json({ region, error: 'PlayStation request failed', items: [] }, 502, 'no-store');
  }
}

// ---------- /api/img ----------
// Some image servers (PlayStation, IGN, VGC…) refuse pictures shown on other websites,
// so the site fetches them itself and keeps them cached for a week.
// Only pictures from the hosts below are allowed, so this can't be used to fetch anything else.
const IMG_HOSTS = /^(image\.api\.playstation\.com|([\w-]+\.)*ignimgs\.com|www\.videogameschronicle\.com|([\w-]+\.)*gamespot\.com|([\w-]+\.)*gnwcdn\.com|cdn\.mos\.cms\.futurecdn\.net|([\w-]+\.)*kotaku\.com|([\w-]+\.)*kinja-img\.com|([\w-]+\.)*steamstatic\.com)$/i;

async function relayImage(url, ctx) {
  const src = url.searchParams.get('u') || '';
  let u;
  try { u = new URL(src); } catch { return new Response('bad image', { status: 400 }); }
  if (u.protocol !== 'https:' || !IMG_HOSTS.test(u.hostname) || u.username || u.port) return new Response('bad image', { status: 400 });
  // PlayStation's originals are huge; ask for a 480px-wide copy.
  if (u.hostname === 'image.api.playstation.com' && !u.searchParams.has('w')) u.searchParams.set('w', '480');
  const cache = caches.default;
  const key = new Request('https://deal-radar.internal/img/' + encodeURIComponent(u.href));
  const hit = await cache.match(key);
  if (hit) return hit;
  try {
    const r = await fetch(u.href, { headers: {
      'accept': 'image/avif,image/webp,image/png,image/jpeg,image/*',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
    }, cf: { cacheTtl: 604800, cacheEverything: true } });
    const type = r.headers.get('content-type') || '';
    if (!r.ok || !type.startsWith('image/') || type.includes('svg')) return new Response('no image', { status: 404, headers: { 'cache-control': 'no-store' } });
    const res = new Response(r.body, { headers: { 'content-type': type, 'cache-control': 'public, max-age=604800', 'x-content-type-options': 'nosniff' } });
    ctx?.waitUntil?.(cache.put(key, res.clone()));
    return res;
  } catch {
    return new Response('no image', { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}

// ---------- /api/ps-search ----------
// Searches the whole PlayStation Store (not just deals) using the store website's own search,
// so a game shows up even when it isn't on sale. Same "not an official API" caveat as above.
const PS_SEARCH_HASH = '4df6284f982e57bec70f23c77e2c219dc792eb19af7fb3d3a81767aa3f1958aa';

function psProduct(p, locale) {
  const price = p.price || p.webctas?.[0]?.price || {};
  const media = p.media || [];
  const pic = PS_IMAGE_ROLES.map(role => media.find(m => m.role === role && m.type === 'IMAGE')).find(Boolean) || media.find(m => m.type === 'IMAGE');
  const id = String(p.id || '');
  return {
    id,
    title: p.name || p.invariantName || '',
    pct: num(price.discountText),
    saleText: price.discountedPrice || price.basePrice || '',
    normalText: price.basePrice || '',
    sale: num(price.discountedPrice || price.basePrice),
    normal: num(price.basePrice),
    isFree: Boolean(price.isFree),
    plusOnly: Boolean(price.isTiedToSubscription),
    platforms: (p.platforms || []).join(' / '),
    img: /^https:\/\//.test(pic?.url || '') ? pic.url : '',
    url: id ? `https://store.playstation.com/${locale}/product/${encodeURIComponent(id)}` : `https://store.playstation.com/${locale}/search/${encodeURIComponent(p.name || '')}`
  };
}

async function psSearch(request, url, ctx) {
  const region = PS_REGIONS[(url.searchParams.get('region') || 'ae').toLowerCase()] ? (url.searchParams.get('region') || 'ae').toLowerCase() : 'ae';
  const locale = PS_REGIONS[region];
  const q = (url.searchParams.get('q') || '').trim().slice(0, 80);
  if (q.length < 2) return json({ region, items: [] });

  const cache = caches.default;
  const key = new Request(`https://deal-radar.internal/api/ps-search-v1/${region}/${encodeURIComponent(q.toLowerCase())}`);
  const hit = await cache.match(key);
  if (hit) return hit;

  const [lang, country] = locale.split('-');
  const displayLocale = `${lang}-${country.toUpperCase()}`;
  // The store has used slightly different search settings over time; try the known ones in turn.
  const variants = [
    { searchTerm: q, searchContext: 'MobileUniversalSearchGame', displayTitleLocale: displayLocale, pageArgs: { size: 50, offset: 0 } },
    { searchTerm: q, searchContext: 'MobileUniversalSearchGame', displayTitleLocale: displayLocale },
    { searchTerm: q, pageArgs: { size: 50, offset: 0 } }
  ];
  let lastWhy = '';
  for (const variables of variants) {
    try {
      const u = 'https://web.np.playstation.com/api/graphql/v1/op?operationName=getSearchResults'
        + '&variables=' + encodeURIComponent(JSON.stringify(variables))
        + '&extensions=' + encodeURIComponent(JSON.stringify({ persistedQuery: { version: 1, sha256Hash: PS_SEARCH_HASH } }));
      const r = await fetch(u, { headers: {
        'x-psn-store-locale-override': locale,
        'content-type': 'application/json',
        'accept': 'application/json',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
      } });
      const data = r.ok ? await r.json() : null;
      const root = data?.data?.universalSearch;
      const list = root?.results || root?.searchResults || root?.products || root?.concepts || [];
      if (!Array.isArray(list) || !root) { lastWhy = data?.errors?.[0]?.message || ('status ' + r.status); continue; }
      // Leave out things the store can't sell right now (no price, or "Unavailable").
      const items = list.map(p => psProduct(p.product || p.defaultProduct || p, locale))
        .filter(x => x.title && (x.isFree || (x.saleText && /\d/.test(x.saleText))));
      const res = json({ region, q, items }, 200, 'public, max-age=1800');
      ctx?.waitUntil?.(cache.put(key, res.clone()));
      return res;
    } catch (e) { lastWhy = 'request failed'; }
  }
  return json({ region, q, error: 'PlayStation search did not answer: ' + lastWhy, items: [] }, 502, 'no-store');
}

// ---------- /api/scores ----------
// Deal Dash leaderboard, kept in the same D1 database as the ratings.
// GET returns the top 3; POST {name, score, coins, ms} saves a visitor's best run.
// One row per visitor; a lower score only updates the name. Simple checks stop obvious cheating:
// the score must be possible for how long the run lasted, and saves are spaced out.
const SCORE_MAX_PER_SECOND = 80;   // the game's top speed gives about 78 points a second
const SCORE_SAVE_GAP_SECONDS = 8;
let scoresReady = false;

async function ensureScores(db) {
  if (scoresReady) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS game_scores (
    visitor TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    score INTEGER NOT NULL,
    coins INTEGER NOT NULL DEFAULT 0,
    country TEXT NOT NULL DEFAULT '',
    updated TEXT NOT NULL
  )`).run();
  scoresReady = true;
}

async function topScores(db) {
  const r = await db.prepare('SELECT name, score, coins FROM game_scores ORDER BY score DESC, updated ASC LIMIT 3').all();
  return (r?.results || []).map(x => ({ name: x.name, score: Number(x.score), coins: Number(x.coins) }));
}

function cleanName(raw) {
  const name = String(raw || '').normalize('NFC').replace(/\s+/g, ' ').trim();
  // letters (any language), numbers, spaces and a few marks; no links
  if (name.length < 2 || name.length > 16) return '';
  if (!/^[\p{L}\p{N} ._\-']+$/u.test(name)) return '';
  if (/https?|www\.|\.com|\.net/i.test(name)) return '';
  return name;
}

async function scores(request, url, env) {
  const db = env.DB;
  if (!db) return json({ error: 'scores not set up' }, 503, 'no-store');
  try {
    await ensureScores(db);
    if (request.method === 'GET') return json({ top: await topScores(db) }, 200, 'public, max-age=15');
    if (request.method !== 'POST') return json({ error: 'GET or POST only' }, 405, 'no-store');
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'forbidden' }, 403, 'no-store');

    let body;
    try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400, 'no-store'); }
    const name = cleanName(body.name);
    if (!name) return json({ error: 'bad_name' }, 400, 'no-store');
    const score = Number(body.score), coins = Number(body.coins), ms = Number(body.ms);
    if (!Number.isInteger(score) || score < 1 || score > 1000000) return json({ error: 'bad_score' }, 400, 'no-store');
    if (!Number.isInteger(coins) || coins < 0 || coins > 100000) return json({ error: 'bad_score' }, 400, 'no-store');
    if (!Number.isFinite(ms) || ms < 1000 || score > (ms / 1000) * SCORE_MAX_PER_SECOND + 30) return json({ error: 'bad_score' }, 400, 'no-store');

    const who = await visitorId(request);
    const now = new Date();
    const mine = await db.prepare('SELECT score, updated FROM game_scores WHERE visitor = ?1').bind(who).first();
    if (mine && now - new Date(mine.updated) < SCORE_SAVE_GAP_SECONDS * 1000) return json({ error: 'too_fast' }, 429, 'no-store');
    if (!mine) {
      await db.prepare('INSERT INTO game_scores (visitor, name, score, coins, country, updated) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
        .bind(who, name, score, coins, String(request.cf?.country || ''), now.toISOString()).run();
    } else if (score > Number(mine.score)) {
      await db.prepare('UPDATE game_scores SET name = ?2, score = ?3, coins = ?4, country = ?5, updated = ?6 WHERE visitor = ?1')
        .bind(who, name, score, coins, String(request.cf?.country || ''), now.toISOString()).run();
    } else {
      await db.prepare('UPDATE game_scores SET name = ?2, updated = ?3 WHERE visitor = ?1').bind(who, name, now.toISOString()).run();
    }
    return json({ top: await topScores(db) }, 200, 'no-store');
  } catch {
    return json({ error: 'failed' }, 500, 'no-store');
  }
}

// ---------- router ----------
const ROUTES = {
  '/api/scores': (req, url, env) => scores(req, url, env),
  '/api/ps-search': (req, url, env, ctx) => psSearch(req, url, ctx),
  '/api/news': (req, url, env, ctx) => news(req, ctx),
  '/api/ps-deals': (req, url, env, ctx) => psDeals(req, url, ctx),
  '/api/img': (req, url, env, ctx) => relayImage(url, ctx),
  '/api/ps-img': (req, url, env, ctx) => relayImage(url, ctx),
  '/api/steam-specials': (req, url, env, ctx) => steamSpecials(req, url, ctx),
  '/api/steam-prices': (req, url) => steamPrices(req, url),
  '/api/epic-free': () => epicFree(),
  '/api/ask': (req, url, env, ctx) => ask(req, url, env, ctx),
  '/api/rating': (req, url, env) => rating(req, url, env)
};

function withSecurity(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  return out;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const route = ROUTES[url.pathname.replace(/\/+$/, '')];
    if (route) return withSecurity(await route(request, url, env, ctx));
    if (url.pathname.startsWith('/api/')) return withSecurity(json({ error: 'not found' }, 404, 'no-store'));
    // Keep the server's own source and the old Netlify files private.
    if (/^\/(netlify|functions)\//.test(url.pathname) || /^\/(netlify\.toml|_worker\.js)$/.test(url.pathname)) {
      return withSecurity(new Response('Not found', { status: 404 }));
    }
    return withSecurity(await env.ASSETS.fetch(request));
  }
};
