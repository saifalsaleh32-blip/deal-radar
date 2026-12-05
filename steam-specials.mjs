// Returns Steam games that are on sale right now, straight from Steam's store search,
// in the visitor's own country and in Steam's own popularity order.
// ?start=0&count=100 pages through them; ?term=red%20dead searches by name.
const decode = s => String(s || '')
  .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

const num = s => {
  const m = String(s || '').replace(/,/g, '').match(/\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : 0;
};

export default async (req, context) => {
  const url = new URL(req.url);
  const start = Math.min(Math.max(parseInt(url.searchParams.get('start') || '0', 10) || 0, 0), 20000);
  const count = Math.min(Math.max(parseInt(url.searchParams.get('count') || '100', 10) || 100, 1), 100);
  const term = (url.searchParams.get('term') || '').slice(0, 80);
  const ccParam = (url.searchParams.get('cc') || '').toLowerCase();
  const cc = (/^[a-z]{2}$/.test(ccParam) ? ccParam : (context?.geo?.country?.code || 'US')).toLowerCase();

  const pageUrl = from => 'https://store.steampowered.com/search/results/?specials=1&infinite=1&l=english'
    + `&cc=${cc}&start=${from}&count=${count}` + (term ? `&term=${encodeURIComponent(term)}` : '');

  // Steam hands back about 25 rows per request whatever we ask for,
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
    return Response.json({ cc, total, start, next, items },
      { headers: { 'cache-control': 'private, max-age=900' } });
  } catch {
    return Response.json({ cc, total: 0, start, next: start, items: [] }, { status: 502 });
  }
};
