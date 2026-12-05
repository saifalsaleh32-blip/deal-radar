// Deal Radar server for Cloudflare Pages.
// Handles /api/* and serves every other file (index.html, app.js, pictures) as-is.
//   /api/steam-specials  Steam games on sale, straight from Steam, in the visitor's country
//   /api/steam-prices    current Steam prices for a list of games, in the visitor's country
//   /api/epic-free       Epic Games Store free games, now and coming up
//   /api/ask             AI briefing and questions (needs ANTHROPIC_API_KEY; off without it)
//   /api/rating          visitor star ratings (needs a D1 database connected as DB)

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
async function steamSpecials(request, url) {
  const start = Math.min(Math.max(parseInt(url.searchParams.get('start') || '0', 10) || 0, 0), 20000);
  const count = Math.min(Math.max(parseInt(url.searchParams.get('count') || '100', 10) || 100, 1), 100);
  const term = (url.searchParams.get('term') || '').slice(0, 80);
  const cc = country(request, url);
  const pageUrl = from => 'https://store.steampowered.com/search/results/?specials=1&infinite=1&l=english'
    + `&cc=${cc}&start=${from}&count=${count}` + (term ? `&term=${encodeURIComponent(term)}` : '');

  // Steam hands back a few dozen rows per request whatever we ask for,
  // so read up to 4 pages in a row to collect about 100 games.
  try {
    const items = [];
    let next = start, total = 0;
    for (let page = 0; page < 4 && items.length < count; page++) {
      const r = await fetch(pageUrl(next), { headers: { 'accept-language': 'en' } });
      if (!r.ok) { if (page === 0) throw new Error('steam ' + r.status); break; }
      const data = await r.json();
      total = Number(data.total_count) || total;
      const rows = String(data.results_html || '').split(/<a\s+href="/).slice(1);
      if (!rows.length) break;
      next += rows.length;
      for (const row of rows) {
        const appId = (row.match(/data-ds-appid="([^"]*)"/) || [])[1] || '';
        if (!/^\d+$/.test(appId)) continue; // skip bundles and packages
        const title = decode((row.match(/class="title"[^>]*>([^<]*)</) || [])[1]);
        const pct = num((row.match(/class="discount_pct"[^>]*>\s*-?(\d+)\s*%/) || [])[1] || (row.match(/data-discount="(\d+)"/) || [])[1]);
        const normalText = decode((row.match(/class="discount_original_price"[^>]*>([^<]*)</) || [])[1]);
        const saleText = decode((row.match(/class="discount_final_price"[^>]*>([^<]*)</) || [])[1]);
        const cents = (row.match(/data-price-final="(\d+)"/) || [])[1];
        if (!title || !pct || !saleText) continue;
        const tip = decode((row.match(/data-tooltip-html="([^"]*)"/) || [])[1]);
        // Steam's own picture for this game (newer games keep their pictures in a different place).
        const capsule = decode((row.match(/<img[^>]*\ssrc="(https:\/\/[^"]+)"/) || [])[1]);
        const rev = tip.match(/(\d+)% of the ([\d,]+) user reviews/);
        items.push({
          appId,
          title,
          pct,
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
      if (term) break; // one page is plenty for a search
    }
    return json({ cc, total, start, next, items });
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

async function ask(request, env) {
  const key = env.ANTHROPIC_API_KEY;
  if (!key) return json({ error: 'AI not configured' }, 501, 'no-store');
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405, 'no-store');
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400, 'no-store'); }
  const deals = String(body.deals || '').slice(0, 12000);
  const question = String(body.question || '').slice(0, 300);
  const today = new Date().toISOString().slice(0, 10);
  const prompt = body.mode === 'question'
    ? `Today is ${today}. You are a gaming deals assistant on a website. Answer the user's question using ONLY the deals listed. Be brief (under 120 words), plain text, no markdown. If nothing fits, say so honestly. Answer in the same language the user writes in.\n\nDEALS:\n${deals}\n\nQUESTION: ${question}`
    : `Today is ${today}. You are a friendly gaming deals assistant on a website. Using ONLY the deals below, write a short briefing (4 to 6 sentences, plain text, no markdown, no lists). Name the standout deals with store, price and discount, mention any free games, and sound like a friend telling someone what's worth grabbing.\n\nDEALS:\n${deals}`;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 400, messages: [{ role: 'user', content: prompt }] })
    });
    if (!r.ok) return json({ error: 'upstream ' + r.status }, 502, 'no-store');
    const data = await r.json();
    const text = (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('').trim();
    return json({ text }, 200, 'no-store');
  } catch {
    return json({ error: 'failed' }, 502, 'no-store');
  }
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

// ---------- router ----------
const ROUTES = {
  '/api/steam-specials': (req, url) => steamSpecials(req, url),
  '/api/steam-prices': (req, url) => steamPrices(req, url),
  '/api/epic-free': () => epicFree(),
  '/api/ask': (req, url, env) => ask(req, env),
  '/api/rating': (req, url, env) => rating(req, url, env)
};

function withSecurity(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = ROUTES[url.pathname.replace(/\/+$/, '')];
    if (route) return withSecurity(await route(request, url, env));
    if (url.pathname.startsWith('/api/')) return withSecurity(json({ error: 'not found' }, 404, 'no-store'));
    // Keep the server's own source and the old Netlify files private.
    if (/^\/(netlify|functions)\//.test(url.pathname) || /^\/(netlify\.toml|_worker\.js)$/.test(url.pathname)) {
      return withSecurity(new Response('Not found', { status: 404 }));
    }
    return withSecurity(await env.ASSETS.fetch(request));
  }
};
