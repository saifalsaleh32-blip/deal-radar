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

  const steamUrl = 'https://store.steampowered.com/search/results/?specials=1&infinite=1&l=english'
    + `&cc=${cc}&start=${start}&count=${count}` + (term ? `&term=${encodeURIComponent(term)}` : '');

  try {
    const r = await fetch(steamUrl, { headers: { 'accept-language': 'en' } });
    if (!r.ok) throw new Error('steam ' + r.status);
    const data = await r.json();
    const html = String(data.results_html || '');
    const rows = html.split(/<a\s+href="/).slice(1);
    const items = [];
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
        count: rev ? Number(rev[2].replace(/,/g, '')) : 0
      });
    }
    return Response.json({ cc, total: Number(data.total_count) || 0, start, items },
      { headers: { 'cache-control': 'private, max-age=900' } });
  } catch {
    return Response.json({ cc, total: 0, start, items: [] }, { status: 502 });
  }
};
