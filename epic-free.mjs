// Returns Epic Games Store free games (current and upcoming) as a small JSON list.
export default async () => {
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
    return Response.json(out, { headers: { 'cache-control': 'public, max-age=1800' } });
  } catch (e) {
    return Response.json([], { status: 502 });
  }
};
