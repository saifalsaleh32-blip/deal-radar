// Returns current Steam prices for a list of app ids, in the visitor's own country.
// Netlify tells us the visitor's country; falls back to ?cc= or the US.
export default async (req, context) => {
  const url = new URL(req.url);
  const ids = (url.searchParams.get('ids') || '').split(',').filter(x => /^\d+$/.test(x)).slice(0, 100);
  const ccParam = (url.searchParams.get('cc') || '').toLowerCase();
  const cc = (/^[a-z]{2}$/.test(ccParam) ? ccParam : (context?.geo?.country?.code || 'US')).toLowerCase();
  if (!ids.length) return Response.json({ cc, prices: {} });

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
    return Response.json({ cc, prices }, { headers: { 'cache-control': 'private, max-age=900' } });
  } catch {
    return Response.json({ cc, prices: {} }, { status: 502 });
  }
};
