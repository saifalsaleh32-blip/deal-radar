// Deal Radar: live Steam deals straight from Steam, Epic and EA deals from CheapShark,
// Epic free games, and an AI briefing.
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // CheapShark store ids: 1 = Steam, 25 = Epic Games Store, 8 = Origin / EA app
  // CheapShark store ids: 1 Steam, 25 Epic Games Store, 31 Blizzard / Battle.net, 8 Origin / EA app
  // Small platform icons for store labels: a computer screen for PC stores, a controller for consoles.
  const PLATFORM_ICONS = {
    pc: '<svg class="plat-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="1.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 20h6M12 16v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    console: '<svg class="plat-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7h10c2.8 0 4.3 2.2 4.7 5l.6 4.2c.3 2.4-2.4 3.5-3.8 1.6L17 16H7l-1.5 1.8c-1.4 1.9-4.1.8-3.8-1.6L2.3 12C2.7 9.2 4.2 7 7 7z" fill="currentColor"/><path d="M6.5 10.5v3M5 12h3" stroke="var(--plat-cut,#fff)" stroke-width="1.6" stroke-linecap="round"/><circle cx="16" cy="11" r="1.1" fill="var(--plat-cut,#fff)"/><circle cx="18" cy="13" r="1.1" fill="var(--plat-cut,#fff)"/></svg>'
  };
  const platformOf = key => key === 'playstation' ? 'console' : 'pc';
  const STORES = { 1: { key: 'steam', name: 'Steam' }, 25: { key: 'epic', name: 'Epic Games' }, 31: { key: 'battlenet', name: 'Battle.net' }, 8: { key: 'ea', name: 'EA' }, ps: { key: 'playstation', name: 'PlayStation' } };
  const PAGE = 24;

  let deals = [], freeGames = [], store = 'all', sortBy = 'popular', query = '', shown = PAGE, aiOn = true;

  const money = n => n === 0 ? 'Free' : '$' + n.toFixed(2);
  const saleTxt = d => d.saleText || money(d.sale);
  const normTxt = d => d.normalText || money(d.normal);
  const fmtDate = iso => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

  // ---------- data ----------
  // Opens the game on the store itself, not on CheapShark.
  function storeLink(id, d) {
    const q = encodeURIComponent(d.title);
    if (id === '1' && d.steamAppID) return `https://store.steampowered.com/app/${encodeURIComponent(d.steamAppID)}/`;
    if (id === '1') return `https://store.steampowered.com/search/?term=${q}`;
    if (id === '25') return `https://store.epicgames.com/en-US/browse?q=${q}&sortBy=relevancy`;
    if (id === '8') return `https://www.ea.com/search?q=${q}`;
    if (id === '31') return 'https://shop.battle.net/';
    return `https://www.cheapshark.com/redirect?dealID=${encodeURIComponent(d.dealID)}`;
  }

  // Hides obscure games: keeps titles with real reviews, a good critic score, or a big-game price.
  const popular = d => d.store === 'steam'
    ? d.count >= 2000 || d.score >= 70
    : d.normal >= 5 || d.score > 0 || d.count > 0;

  async function fetchRows(id, extra) {
    const url = `https://www.cheapshark.com/api/1.0/deals?storeID=${id}&onSale=1&pageSize=60${extra}`;
    const r = await fetch(url);
    if (!r.ok) throw new Error('CheapShark ' + r.status);
    return r.json();
  }

  const STORE_BY_ID = { 1: '1', 25: '25', 31: '31', 8: '8' };

  function mapRow(d) {
    const id = STORE_BY_ID[d.storeID];
    if (!id) return null;
    return {
      id: d.dealID,
      title: d.title,
      store: STORES[id].key,
      sale: Number(d.salePrice),
      normal: Number(d.normalPrice),
      pct: Math.round(Number(d.savings)),
      rating: Number(d.dealRating) || 0,
      score: Number(d.metacriticScore) || 0,
      steamPct: Number(d.steamRatingPercent) || 0,
      steamText: d.steamRatingText || '',
      count: Number(d.steamRatingCount) || 0,
      img: d.steamAppID ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${d.steamAppID}/header.jpg` : d.thumb,
      thumb: d.thumb,
      appId: id === '1' ? (d.steamAppID || '') : '',
      local: false,
      url: storeLink(id, d)
    };
  }

  function dedupe(list) {
    const seen = new Set();
    return list.filter(d => {
      const k = d.store + '|' + d.title.toLowerCase();
      if (seen.has(k)) return false; seen.add(k); return true;
    });
  }

  async function loadStore(id) {
    // Three lists per store: best value, big (AAA) games, and the most-reviewed (popular) games.
    const lists = await Promise.allSettled([
      fetchRows(id, '&sortBy=Deal%20Rating'),
      fetchRows(id, '&AAA=1&sortBy=Savings'),
      fetchRows(id, '&sortBy=Reviews')
    ]);
    return lists.flatMap(l => l.status === 'fulfilled' ? l.value : [])
      .map(mapRow).filter(d => d && d.pct >= 10 && d.sale > 0 && popular(d));
  }

  // ---------- Steam, straight from Steam's store (local prices, popularity order) ----------
  const STEAM_PAGE = 100;
  let steamNext = 0, steamTotal = 0, steamLoading = false, steamDirect = false;

  // ---------- Epic, page by page through CheapShark ----------
  let epicPage = 2, epicDone = false, epicLoading = false;

  async function epicRows(page) {
    const rows = await fetchRows('25', `&sortBy=Deal%20Rating&pageNumber=${page}`);
    if (rows.length < 60) epicDone = true;
    return rows.map(mapRow).filter(d => d && d.pct >= 10 && d.sale > 0 && popular(d));
  }

  async function loadEpic() {
    // First two pages of best-value deals, plus the big (AAA) games.
    const lists = await Promise.allSettled([epicRows(0), epicRows(1), fetchRows('25', '&AAA=1&sortBy=Savings')]);
    const out = [];
    lists.forEach((l, i) => {
      if (l.status !== 'fulfilled') return;
      out.push(...(i < 2 ? l.value : l.value.map(mapRow).filter(d => d && d.pct >= 10 && d.sale > 0)));
    });
    return out;
  }

  async function moreEpic() {
    if (epicLoading || epicDone) return false;
    epicLoading = true;
    try {
      const rows = await epicRows(epicPage);
      epicPage += 1;
      deals = dedupe([...deals, ...rows]);
      return true;
    } catch { epicDone = true; return false; }
    finally { epicLoading = false; }
  }

  function steamItem(x) {
    return {
      id: 'steam-' + x.appId,
      title: x.title,
      store: 'steam',
      sale: x.sale,
      normal: x.normal,
      pct: x.pct,
      saleText: x.saleText,
      normalText: x.normalText,
      rating: Math.round(x.pct * (x.steamPct || 50) / 10),
      score: 0,
      steamPct: x.steamPct,
      steamText: x.reviewText,
      count: x.count,
      // Big header picture from the same folder as Steam's small picture; the small one is the fallback.
      img: x.capsule ? x.capsule.replace(/\/capsule_[^/?]*\.jpg/, '/header.jpg') : `https://cdn.cloudflare.steamstatic.com/steam/apps/${x.appId}/header.jpg`,
      thumb: x.capsule || '',
      appId: x.appId,
      local: true,
      url: `https://store.steampowered.com/app/${x.appId}/`
    };
  }

  async function steamPage(start, term) {
    const r = await fetch(`/api/steam-specials?start=${start}&count=${STEAM_PAGE}` + (term ? '&term=' + encodeURIComponent(term) : ''));
    if (!r.ok) throw new Error('steam ' + r.status);
    const data = await r.json();
    if (!data.items || !data.items.length) throw new Error('steam empty');
    return data;
  }

  async function moreSteam() {
    if (steamLoading || !steamDirect || steamNext >= steamTotal) return false;
    steamLoading = true;
    try {
      const data = await steamPage(steamNext);
      steamNext = data.next > steamNext ? data.next : steamNext + STEAM_PAGE;
      deals = dedupe([...deals, ...data.items.map(steamItem)]);
      return true;
    } catch { return false; }
    finally { steamLoading = false; }
  }

  // ---------- PlayStation Store (UAE, Saudi Arabia or US prices) ----------
  const PS_REGIONS = { ae: 'UAE', sa: 'Saudi Arabia', us: 'USA' };
  const PS_PAGE = 60;
  let psRegion = (() => { try { const r = localStorage.getItem('dr_ps_region'); return PS_REGIONS[r] ? r : 'ae'; } catch { return 'ae'; } })();
  let psAvailable = false, psNext = 0, psDone = true, psLoading = false, psTotal = 0;

  function psItem(x) {
    return {
      id: 'ps-' + x.id,
      title: x.title,
      store: 'playstation',
      sale: x.sale,
      normal: x.normal,
      pct: x.pct,
      saleText: x.saleText,
      normalText: x.normalText,
      rating: x.pct,
      score: 0, steamPct: 0, steamText: '', count: 0, platforms: x.platforms || '',
      // PlayStation's pictures load through our site (small and cached); the original is the backup.
      img: x.img ? '/api/img?u=' + encodeURIComponent(x.img) : '', thumb: x.img || '',
      local: true,
      where: x.pct ? (x.plusOnly ? 'PS Plus price · ' : '') + PS_REGIONS[psRegion] + ' store price'
        : (x.isFree ? 'Free to play' : 'Not on sale right now') + ' · ' + PS_REGIONS[psRegion] + ' store',
      url: x.url
    };
  }

  async function psPage(offset) {
    const r = await fetch(`/api/ps-deals?region=${psRegion}&offset=${offset}&size=${PS_PAGE}`);
    if (!r.ok) throw new Error('ps ' + r.status);
    const data = await r.json();
    if (!data.items) throw new Error('ps empty');
    psTotal = data.total || psTotal;
    psNext = data.next || offset + PS_PAGE;
    psDone = Boolean(data.isLast) || psNext >= psTotal;
    return data.items.map(psItem);
  }

  async function morePs() {
    if (psLoading || psDone || !psAvailable) return false;
    psLoading = true;
    try { deals = dedupe([...deals, ...await psPage(psNext)]); return true; }
    catch { psDone = true; return false; }
    finally { psLoading = false; }
  }

  async function switchPsRegion(region) {
    if (!PS_REGIONS[region] || region === psRegion) return;
    psRegion = region;
    try { localStorage.setItem('dr_ps_region', region); } catch {}
    deals = deals.filter(d => d.store !== 'playstation');
    psNext = 0; psDone = false; psTotal = 0;
    $('grid').innerHTML = '<div class="empty">Loading PlayStation deals…</div>';
    try { deals = dedupe([...deals, ...await psPage(0)]); } catch { psDone = true; }
    shown = PAGE;
    render();
  }

  let firstShown = false;
  async function loadDeals() {
    const add = list => {
      deals = dedupe([...deals, ...list]);
      if (firstShown) { renderTop(); updateMore(); }
    };
    const others = [loadEpic(), loadStore('31'), loadStore('8')].map(p => p.then(add, () => {}));
    const ps = psPage(0).then(v => { psAvailable = v.length > 0; add(v); }, () => {});
    try {
      const v = await steamPage(0);
      steamDirect = true;
      steamTotal = v.total;
      steamNext = v.next || STEAM_PAGE;
      deals = dedupe([...v.items.map(steamItem), ...deals]);
    } catch {
      // Steam didn't answer: fall back to CheapShark's Steam deals, then check prices with Steam.
      try { add(await localSteamPrices(await loadStore('1'))); } catch {}
    }
    const rest = Promise.all([...others, ps]);
    if (!deals.length) await rest;
    if (!deals.length) throw new Error('no deals');
    // The other stores keep arriving in the background; the briefing waits for all of them.
    rest.then(() => { renderTop(); updateMore(); brief(); });
  }

  // Understands short names and numbers: "gta6" -> "grand theft auto 6" / "grand theft auto vi".
  const ALIASES = { gta: 'grand theft auto', cod: 'call of duty', rdr: 'red dead redemption', fc: 'ea sports fc',
    tlou: 'the last of us', gow: 'god of war', ac: "assassin's creed", nfs: 'need for speed', re: 'resident evil',
    mw: 'modern warfare', bo: 'black ops', botw: 'breath of the wild', mk: 'mortal kombat', sf: 'street fighter' };
  const ROMAN = { 1: 'i', 2: 'ii', 3: 'iii', 4: 'iv', 5: 'v', 6: 'vi', 7: 'vii', 8: 'viii', 9: 'ix', 10: 'x' };
  // Titles and searches become plain words ("Grand Theft Auto VI" -> "grand theft auto vi").
  const normKey = t => ' ' + String(t).toLowerCase().replace(/[™®©]/g, '').replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  function searchForms(q) {
    const words = q.toLowerCase().replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d)([a-z])/g, '$1 $2').split(/[^a-z0-9']+/).filter(Boolean);
    const expanded = words.map(w => ALIASES[w] || w).join(' ');
    const roman = expanded.split(' ').map(w => ROMAN[w] || w).join(' ');
    return { term: expanded || q, romanTerm: roman !== expanded ? roman : '', keys: [...new Set([q, words.join(' '), expanded, roman].map(normKey))].filter(k => k.trim().length >= 2) };
  }
  let queryKeys = [];
  // Matches at the start of a word. A number at the end must be a whole word,
  // so "gta 6" finds "Grand Theft Auto VI" but not "Vice City"; "cyberp" still finds "Cyberpunk".
  const matchesQuery = d => {
    const t = normKey(d.title);
    return queryKeys.some(k => {
      const last = k.trim().split(' ').pop();
      const whole = /^\d+$/.test(last) || /^(i|ii|iii|iv|v|vi|vii|viii|ix|x)$/.test(last);
      return t.includes(whole ? k : k.trimEnd());
    });
  };

  // Whole PlayStation Store search (sale or not), in the chosen PS region.
  async function psSearchItems(term) {
    const r = await fetch(`/api/ps-search?region=${psRegion}&q=${encodeURIComponent(term)}`);
    if (!r.ok) throw new Error('ps search ' + r.status);
    return ((await r.json()).items || []).map(psItem);
  }

  async function searchDeals(raw) {
    const { term, romanTerm } = searchForms(raw);
    const q = term;
    const [steam, other, ps, psRoman] = await Promise.allSettled([
      steamPage(0, q),
      fetch(`https://www.cheapshark.com/api/1.0/deals?storeID=${steamDirect ? '25,31,8' : '1,25,31,8'}&onSale=1&pageSize=60&title=${encodeURIComponent(q)}`)
        .then(r => r.ok ? r.json() : []),
      psAvailable ? psSearchItems(term) : Promise.resolve([]),
      psAvailable && romanTerm ? psSearchItems(romanTerm) : Promise.resolve([])
    ]);
    const steamList = steam.status === 'fulfilled' ? steam.value.items.map(steamItem) : [];
    let otherList = other.status === 'fulfilled' ? other.value.map(mapRow).filter(d => d && d.pct >= 10 && d.sale > 0) : [];
    otherList = await localSteamPrices(otherList);
    const psList = [ps, psRoman].flatMap(r => r.status === 'fulfilled' ? r.value : []);
    // Keep only results that really match what was typed (store searches can be loose).
    return dedupe([...steamList, ...otherList, ...psList]).filter(matchesQuery);
  }

  // Swaps CheapShark's US prices for Steam's own prices in the visitor's country.
  // Games not discounted in that country are removed.
  async function localSteamPrices(list) {
    const ids = [...new Set(list.filter(d => d.appId).map(d => d.appId))];
    if (!ids.length) return list;
    const chunks = [];
    for (let i = 0; i < ids.length; i += 90) chunks.push(ids.slice(i, i + 90));
    const res = await Promise.allSettled(chunks.map(c => fetch('/api/steam-prices?ids=' + c.join(',')).then(r => r.ok ? r.json() : null)));
    const prices = {};
    let got = false;
    for (const r of res) if (r.status === 'fulfilled' && r.value) { Object.assign(prices, r.value.prices); got = true; }
    if (!got) return list; // keep US prices if Steam didn't answer
    return list.filter(d => {
      if (!d.appId) return true;
      const p = prices[d.appId];
      if (!p) return true;
      if (!p.pct) return false;
      Object.assign(d, { sale: p.final, normal: p.initial, pct: p.pct, saleText: p.text, normalText: p.initialText, local: true });
      return true;
    });
  }

  async function loadFree() {
    try {
      const r = await fetch('/api/epic-free');
      if (!r.ok) throw 0;
      freeGames = await r.json();
    } catch { freeGames = []; }
  }

  // ---------- render ----------
  function render() { renderTop(); renderGrid(); }

  // Counts, store tabs, deepest cuts and Epic freebies (not the deal cards).
  function renderTop() {
    const counts = {};
    for (const s of Object.values(STORES)) counts[s.key] = deals.filter(d => d.store === s.key).length;
    if (steamDirect) counts.steam = Math.max(counts.steam, steamTotal);
    if (psAvailable) counts.playstation = Math.max(counts.playstation, psTotal);
    counts.all = counts.steam + counts.epic + counts.battlenet + counts.ea + counts.playstation;
    const fmtN = n => n.toLocaleString('en-US');
    const best = deals.reduce((a, d) => Math.max(a, d.pct), 0);
    // "under $5" only counts prices that are in dollars (PlayStation UAE/Saudi prices are in local money)
    const under5 = deals.filter(d => d.sale <= 5 && !(d.store === 'playstation' && psRegion !== 'us')).length;
    if ($('psRegion')) $('psRegion').hidden = !(psAvailable && store === 'playstation');
    const nowFree = freeGames.filter(g => g.status === 'now').length;
    $('upd').textContent = `Live · ${fmtN(counts.all)} deals · updated ${new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
    $('stats').innerHTML = [[fmtN(counts.all), 'deals'], [best + '%', 'best cut'], [under5, 'under $5'], [nowFree, 'free on Epic']]
      .map(([n, l]) => `<div class="stat"><strong>${esc(n)}</strong><span>${esc(l)}</span></div>`).join('');

    $('seg').innerHTML = ['all', 'steam', 'playstation', 'epic', 'battlenet', 'ea'].filter(k => k === 'all' || counts[k] > 0).map(k =>
      `<button type="button" data-s="${k}" aria-pressed="${store === k}">${k === 'all' ? '' : PLATFORM_ICONS[platformOf(k)]}${k === 'all' ? 'All stores' : Object.values(STORES).find(s => s.key === k).name} (${fmtN(counts[k])})</button>`).join('');

    const top = [...deals].sort((a, b) => b.pct - a.pct).slice(0, 6);
    $('bars').innerHTML = top.map(d => `<div class="bar"><div><div class="lab">${esc(d.title)}</div><div class="trk"><div class="fil" style="width:${d.pct}%"></div></div></div><div class="pct">-${d.pct}%</div></div>`).join('');

    renderFree();
  }

  function renderFree() {
    if (!freeGames.length) { $('free').innerHTML = '<p class="note">Free games show up here once the site is deployed (see README).</p>'; return; }
    $('free').innerHTML = freeGames.slice(0, 4).map(g => `
      <a class="free-item" href="${esc(safe(g.url))}" target="_blank" rel="noopener">
        ${g.img ? `<img src="${esc(safe(g.img))}" alt="" loading="lazy">` : '<img alt="">'}
        <div><strong>${esc(g.title)}</strong>
        <span class="${g.status === 'now' ? 'now' : ''}">${g.status === 'now' ? 'Free now · until ' + esc(fmtDate(g.end)) : 'Free from ' + esc(fmtDate(g.start))}</span></div>
      </a>`).join('');
  }

  function filtered() {
    let list = query ? dedupe([...deals.filter(matchesQuery), ...searchResults]) : deals;
    if (store !== 'all') list = list.filter(d => d.store === store);
    const cmp = { popular: (a, b) => (b.count - a.count) || (b.score - a.score) || (b.rating - a.rating), rating: (a, b) => b.rating - a.rating, pct: (a, b) => b.pct - a.pct, price: (a, b) => a.sale - b.sale, score: (a, b) => (b.score || b.steamPct) - (a.score || a.steamPct) }[sortBy];
    return [...list].sort(cmp);
  }

  // The grid only ever adds cards at the bottom, so cards on screen never jump around.
  // Fresh deals load in the background before they're needed, so "Show more" is instant.
  const keyOf = d => d.id || (d.store + '|' + d.title);
  let rendered = new Set(), wantMore = false, toppingUp = false, moreWatch = null;

  function renderGrid() { // full redraw: first load, or the store, sort or search changed
    rendered = new Set();
    const list = filtered();
    if (!list.length) {
      $('grid').innerHTML = `<div class="empty">${searching ? 'Searching all deals…' : query ? 'No deals on this game right now.' : 'No deals match. Try another store.'}</div>`;
      $('more')?.remove(); return;
    }
    $('grid').innerHTML = '';
    addCards(list, shown);
  }

  function addCards(list, n) {
    const fresh = list.filter(d => !rendered.has(keyOf(d))).slice(0, n);
    fresh.forEach(d => rendered.add(keyOf(d)));
    $('grid').insertAdjacentHTML('beforeend', fresh.map(card).join(''));
    updateMore(list);
  }

  // Which stores still have more deals to fetch for the current tab (not while searching).
  function fetchable() {
    if (query) return [];
    const on = k => store === 'all' || store === k;
    const out = [];
    if (steamDirect && steamNext < steamTotal && on('steam')) out.push(moreSteam);
    if (!epicDone && on('epic')) out.push(moreEpic);
    if (psAvailable && !psDone && on('playstation')) out.push(morePs);
    return out;
  }

  function updateMore(list = filtered()) {
    const waiting = list.filter(d => !rendered.has(keyOf(d))).length;
    let b = $('more');
    if (!waiting && !fetchable().length && !toppingUp) { b?.remove(); return; }
    if (!b) {
      b = document.createElement('button');
      b.id = 'more'; b.className = 'more'; b.type = 'button';
      b.onclick = showMore;
      $('grid').after(b);
      watchMore(b);
    }
    const busy = wantMore && !waiting;
    b.disabled = busy;
    b.textContent = busy ? 'Loading more deals…' : 'Show more';
  }

  function showMore() {
    const list = filtered();
    const waiting = list.filter(d => !rendered.has(keyOf(d))).length;
    shown += PAGE;
    if (waiting) addCards(list, PAGE);
    else { wantMore = true; updateMore(list); }
    topUp();
  }

  // Fetch the next batch from every store at once; each store's games are ready as soon as they arrive.
  async function topUp() {
    if (toppingUp) return;
    const tasks = fetchable();
    if (!tasks.length) return;
    // Plenty already loaded and not on screen yet: no need to fetch.
    if (!wantMore && filtered().filter(d => !rendered.has(keyOf(d))).length >= PAGE * 2) return;
    toppingUp = true;
    const arrived = () => {
      renderTop();
      const list = filtered();
      if (wantMore && list.some(d => !rendered.has(keyOf(d)))) { wantMore = false; addCards(list, PAGE); }
      else updateMore(list);
    };
    await Promise.all(tasks.map(fn => fn().then(ok => { if (ok) arrived(); }, () => {})));
    toppingUp = false;
    wantMore = false;
    arrived();
  }

  // Start fetching the next batch when the visitor scrolls close to the button.
  function watchMore(b) {
    if (!('IntersectionObserver' in window)) return;
    moreWatch?.disconnect();
    moreWatch = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) topUp(); }, { rootMargin: '1500px 0px' });
    moreWatch.observe(b);
  }

  function card(d) {
    const s = Object.values(STORES).find(x => x.key === d.store);
    const review = d.score ? `Metacritic ${d.score}` : d.steamText ? (d.steamPct ? `${d.steamText} (${d.steamPct}%)` : d.steamText) : '';
    return `<a class="card" href="${esc(d.url)}" target="_blank" rel="noopener">
      <div class="img"><img src="${esc(safe(d.img))}" alt="" loading="lazy" referrerpolicy="no-referrer" data-fallback="${esc(safe(d.thumb))}"></div>
      ${d.pct ? `<div class="tag">-${d.pct}%</div>` : ''}
      <div class="body">
        <span class="store s-${d.store}">${PLATFORM_ICONS[platformOf(d.store)]}<span>${esc(s.name)} · ${esc(d.store === 'playstation' ? (d.platforms || 'PS4 / PS5') : 'PC')}</span></span>
        <h3>${esc(d.title)}</h3>
        ${review ? `<div class="meta">${esc(review)}</div>` : ''}
        <div class="price"><strong>${esc(saleTxt(d))}</strong>${d.pct ? `<s>${esc(normTxt(d))}</s>` : ''}</div>
        <div class="where">${esc(d.where || (d.local ? 'Price in your region' : 'US price, may differ in your region'))}</div>
      </div>
    </a>`;
  }

  const safe = u => /^https:\/\//.test(u || '') || /^\/api\/img\?u=/.test(u || '') ? u : '';

  // If a Steam header image is missing, fall back to CheapShark's thumbnail.
  // If the big picture fails, try the small one; if that fails too, show a tidy placeholder.
  document.addEventListener('error', e => {
    const img = e.target;
    if (img.tagName !== 'IMG') return;
    if (img.dataset.fallback && !img.dataset.triedFallback) {
      img.dataset.triedFallback = '1';
      img.src = img.dataset.fallback;
      return;
    }
    const box = img.closest('.img');
    if (box) { box.classList.add('noimg'); img.remove(); }
    else img.style.visibility = 'hidden';
  }, true);

  $('seg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; store = b.dataset.s; shown = PAGE; render(); });
  const regionSel = $('psRegion');
  if (regionSel) {
    regionSel.value = psRegion;
    regionSel.addEventListener('change', e => switchPsRegion(e.target.value));
  }
  $('sort').addEventListener('change', e => { sortBy = e.target.value; shown = PAGE; renderGrid(); });
  // Search: shows matches already loaded right away, then asks Steam, CheapShark and the PlayStation Store.
  let searchResults = [], searching = false, searchTimer = 0, searchToken = 0;
  $('search').addEventListener('input', e => {
    query = e.target.value.trim().toLowerCase(); shown = PAGE;
    queryKeys = query ? searchForms(query).keys : [];
    searchResults = []; clearTimeout(searchTimer);
    searching = query.length >= 2;
    renderGrid();
    if (!searching) return;
    const token = ++searchToken;
    searchTimer = setTimeout(async () => {
      try { const found = await searchDeals(query); if (token === searchToken) searchResults = found; }
      catch { if (token === searchToken) searchResults = []; }
      if (token === searchToken) { searching = false; renderGrid(); }
    }, 400);
  });

  // ---------- AI ----------
  function dealText() {
    const lines = [...deals].sort((a, b) => b.rating - a.rating).slice(0, 60).map(d =>
      `${d.title} | ${Object.values(STORES).find(s => s.key === d.store).name} | ${saleTxt(d)} (${d.pct}% off, was ${normTxt(d)})${d.score ? ' | Metacritic ' + d.score : ''}${d.steamText ? ' | Steam: ' + d.steamText : ''}`);
    const free = freeGames.map(g => `${g.title} | Epic Games | ${g.status === 'now' ? 'FREE now until ' + g.end.slice(0, 10) : 'free from ' + g.start.slice(0, 10)}`);
    return [...free, ...lines].join('\n');
  }

  async function callAI(body) {
    const r = await fetch('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.status === 501) { aiOn = false; throw new Error('off'); }
    if (r.status === 429) {
      const e = await r.json().catch(() => ({}));
      const err = new Error('limit'); err.limit = e.error; throw err;
    }
    if (!r.ok) throw new Error('ai ' + r.status);
    const text = ((await r.json()).text || '').trim();
    if (!text) throw new Error('empty answer');
    return text;
  }

  // Summary written in the browser, used when no AI key is set. Same layout SAIF uses.
  function localBrief() {
    const now = freeGames.filter(g => g.status === 'now');
    const picks = [];
    for (const g of now.slice(0, 2)) picks.push(`- ${g.title} | Epic Games | Free | Free | Claim before ${fmtDate(g.end)}`);
    const best = [...deals].filter(d => d.pct >= 50).sort((a, b) => (b.score || b.steamPct) * b.pct - (a.score || a.steamPct) * a.pct);
    const deep = [...deals].sort((a, b) => b.pct - a.pct || b.rating - a.rating);
    for (const d of [...best.slice(0, 3), ...deep.slice(0, 2)]) {
      if (picks.length >= 6 || picks.some(p => p.includes('- ' + d.title + ' |'))) continue;
      picks.push(`- ${d.title} | ${storeName(d)} | ${saleTxt(d)} | ${d.pct}% off | ${d.steamText || (d.score ? 'Metacritic ' + d.score : 'Big discount')}`);
    }
    return "Here are today's standout deals:\n" + picks.join('\n');
  }
  const storeName = d => Object.values(STORES).find(s => s.key === d.store).name;
  const STORE_KEYS = { steam: 'steam', 'epic games': 'epic', epic: 'epic', 'battle.net': 'battlenet', ea: 'ea', 'ea app': 'ea', playstation: 'playstation' };
  const simpleName = t => String(t || '').toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

  // Turns SAIF's "- Game | Store | Price | Discount | Why" lines into tidy rows.
  // Falls back to plain text when the answer doesn't follow that layout.
  function showBrief(box, text) {
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const rows = lines.filter(l => /^[-•*]\s/.test(l)).map(l => l.replace(/^[-•*]\s+/, '').split('|').map(p => p.trim()));
    const good = rows.filter(r => r.length >= 4 && r[0]);
    if (good.length < 2) { box.classList.remove('has-list'); box.textContent = text; return; }
    const intro = lines.filter(l => !/^[-•*]\s/.test(l)).join(' ');
    const html = good.slice(0, 7).map(([title, storeTxt, price, off, why = '']) => {
      const key = STORE_KEYS[(storeTxt || '').toLowerCase()] || '';
      const want = simpleName(title);
      const free = /free/i.test(off) || /free/i.test(price);
      const match = free ? freeGames.find(g => simpleName(g.title) === want)
        : deals.find(d => simpleName(d.title) === want && (!key || d.store === key)) || deals.find(d => simpleName(d.title) === want);
      const link = match && /^https:\/\//.test(match.url || '') ? match.url : '';
      const tag = link ? 'a' : 'div';
      return `<li><${tag} class="pick${free ? ' is-free' : ''}"${link ? ` href="${esc(link)}" target="_blank" rel="noopener"` : ''}>
        <span class="pick-main"><strong dir="auto">${esc(title)}</strong><span class="pick-why" dir="auto">${esc(why)}</span></span>
        <span class="pick-store ${esc(key)}">${esc(storeTxt)}</span>
        <span class="pick-price"><b>${esc(free ? 'Free' : price)}</b>${free ? '' : `<em>${esc(off.replace(/\s*off$/i, '').replace(/^(\d+)%?$/, '-$1%'))}</em>`}</span>
      </${tag}></li>`;
    }).join('');
    box.classList.add('has-list');
    box.innerHTML = (intro ? `<p class="pick-intro" dir="auto">${esc(intro)}</p>` : '') + `<ul class="picks">${html}</ul>`;
  }

  async function brief() {
    const box = $('briefText');
    let text;
    try { text = await callAI({ mode: 'brief', deals: dealText() }); }
    catch { text = localBrief(); }
    box.classList.remove('wait');
    showBrief(box, text);
  }

  async function ask(q) {
    q = q.trim(); if (!q) return;
    const out = $('ans'); out.hidden = false;
    const OFF = 'SAIF is taking a break right now. The deals below are still up to date.';
    if (!aiOn) { out.textContent = OFF; return; }
    out.textContent = 'SAIF is thinking…';
    try { out.textContent = await callAI({ mode: 'question', question: q, deals: dealText() }); }
    catch (e) {
      out.textContent = !aiOn ? OFF
        : e.limit === 'visitor_limit' ? "You've asked SAIF a lot today. Come back tomorrow for more answers."
        : e.limit === 'site_limit' ? 'SAIF has answered a lot of questions today. He will be back tomorrow.'
        : "Couldn't answer right now. Try again in a minute.";
    }
  }
  $('askForm').addEventListener('submit', e => { e.preventDefault(); ask($('q').value); });
  // Question ideas: six at a time from a bigger list, with a button that swaps in new ones.
  const QUESTION_IDEAS = [
    'Best deal right now?', 'Anything free?', 'Good games under $10', 'Highest rated deals',
    'Best PlayStation deal?', 'Co-op games on sale', 'Best open-world deal?', 'Hidden gems under $5',
    'Best horror game on sale?', 'Something short for this weekend', 'Best racing or sports deal?',
    'Best RPG on sale?', 'Games to play with friends online', 'Best deal on a new release?',
    'Biggest discount today?', 'Good story games on sale', 'Best shooter deal?', 'Relaxing games on sale'
  ];
  let ideaStart = 0;
  function showIdeas() {
    const pick = [];
    for (let i = 0; i < 6; i++) pick.push(QUESTION_IDEAS[(ideaStart + i) % QUESTION_IDEAS.length]);
    $('chips').innerHTML = pick.map(q => `<button type="button">${esc(q)}</button>`).join('')
      + '<button type="button" class="more-ideas" aria-label="Show other questions">More ideas ↻</button>';
  }
  ideaStart = Math.floor(Math.random() * QUESTION_IDEAS.length);
  showIdeas();
  $('chips').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.classList.contains('more-ideas')) { ideaStart = (ideaStart + 6) % QUESTION_IDEAS.length; showIdeas(); return; }
    $('q').value = b.textContent; ask(b.textContent);
  });

  // ---------- start ----------
  (async () => {
    try {
      await Promise.all([loadDeals(), loadFree()]);
      render();
      firstShown = true;
    } catch (err) {
      $('upd').textContent = 'Couldn\'t load deals right now.';
      $('grid').innerHTML = '<div class="empty">The deals service didn\'t answer. Refresh the page in a minute.</div>';
      $('briefText').textContent = '';
    }
  })();
})();

// ---------- Gaming news ----------
// Picture cards with the headline under each picture, newest first: stories from big news sites
// plus official update posts from popular Steam games (many of them free). Each card opens the full story.
(() => {
  const main = document.querySelector('main');
  if (!main) return;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safe = u => /^https:\/\//.test(u || '') ? u : '';
  const STEP = 12;
  let items = [], shown = STEP;

  const section = document.createElement('section');
  section.className = 'band tight news-band';
  section.id = 'news';
  section.innerHTML = `<div class="wrap">
      <div class="news-head">
        <div><h2>Gaming news</h2><p class="note" id="newsNote">Loading the latest stories…</p></div>
      </div>
      <div class="grid news-grid" id="newsGrid"></div>
    </div>`;
  main.after(section);
  const grid = section.querySelector('#newsGrid'), note = section.querySelector('#newsNote');

  const ago = iso => {
    const m = Math.max(1, Math.round((Date.now() - new Date(iso)) / 60000));
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
    const d = Math.round(h / 24);
    return d + (d === 1 ? ' day ago' : ' days ago');
  };

  function render() {
    grid.innerHTML = items.slice(0, shown).map(n => `
      <a class="news-card" href="${esc(safe(n.link))}" target="_blank" rel="noopener">
        <div class="img${safe(n.img) ? '' : ' noimg'}">${safe(n.img) ? `<img src="${esc(n.img)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-fallback="${esc('/api/img?u=' + encodeURIComponent(n.img))}">` : ''}${n.kind === 'update' ? '<span class="news-badge">Game update</span>' : ''}</div>
        <div class="news-body">
          <div class="news-meta"><span class="news-src">${esc(n.source)}</span><span>${esc(ago(n.date))}</span></div>
          <h3>${esc(n.title)}</h3>
          ${n.summary ? `<p>${esc(n.summary)}</p>` : ''}
        </div>
      </a>`).join('');
    section.querySelector('.news-more')?.remove();
    if (items.length > shown) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'more news-more'; b.textContent = `More news (${items.length - shown})`;
      b.onclick = () => { shown += STEP; render(); };
      grid.after(b);
    }
  }

  fetch('/api/news').then(r => r.ok ? r.json() : null).then(data => {
    if (!data || !data.items || !data.items.length) { section.remove(); return; }
    items = data.items;
    const sites = [...new Set(items.filter(n => n.kind !== 'update').map(n => n.source))];
    const updates = items.filter(n => n.kind === 'update').length;
    note.textContent = `${items.length} stories from ${sites.join(', ')}${updates ? ', plus official game updates from Steam' : ''}. Tap a story to read it in full.`;
    render();
  }).catch(() => section.remove());
})();

// ---------- Support (Ko-fi tips) ----------
// A friendly "buy me a coffee" card above the footer, and a button in the footer.
// Both open the Ko-fi page in a new tab; nothing from Ko-fi loads on this site.
(() => {
  const KOFI_URL = 'https://ko-fi.com/dealradarjo';
  const CUP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h13v5a6 6 0 0 1-6 6H10a6 6 0 0 1-6-6zm13 1h1.5a2.5 2.5 0 0 1 0 5H17" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M11.5 10.6c-.9-1-2.6-.4-2.6 1 0 1.3 1.7 2.3 2.6 3 .9-.7 2.6-1.7 2.6-3 0-1.4-1.7-2-2.6-1z" fill="currentColor"/><path d="M8 3.5c0 1 1 1.2 1 2.2M12 3.5c0 1 1 1.2 1 2.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  const footer = document.querySelector('footer');
  if (!footer) return;

  const band = document.createElement('section');
  band.className = 'band support-band';
  band.innerHTML = `<div class="wrap"><div class="support">
      <div class="support-cup">${CUP}</div>
      <div class="support-text">
        <h2>Saved some money today?</h2>
        <p>Deal Radar is free for everyone and made by one person. If it helped you find a good deal, you can buy me a coffee to keep it running.</p>
      </div>
      <a class="support-btn" href="${KOFI_URL}" target="_blank" rel="noopener">${CUP}<span>Buy me a coffee</span></a>
    </div></div>`;
  footer.before(band);

  const actions = document.createElement('div');
  actions.className = 'foot-actions';
  const link = document.createElement('a');
  link.className = 'foot-support'; link.href = KOFI_URL; link.target = '_blank'; link.rel = 'noopener';
  link.innerHTML = CUP + '<span>Support Deal Radar</span>';
  actions.append(link);
  footer.querySelector('.wrap')?.prepend(actions);
})();

// ---------- Visitor star ratings ----------
// A small popup asks for 1 to 5 stars (plus an optional note) 40 seconds into a visit,
// at most once a month unless the visitor rates. A "Rate Deal Radar" button in the footer
// opens it any time. The average shows under the title once there are 3 or more ratings.
// Everything stays hidden if the ratings database isn't connected yet.
(() => {
  const $ = id => document.getElementById(id);
  const ASK_AFTER_MS = 40000;
  const SNOOZE_DAYS = 30;
  const LABELS = ['', 'Not good', 'Could be better', "It's okay", 'Good', 'Love it'];
  const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.5l-5.9 3.1 1.2-6.5-4.8-4.6 6.6-.9z"/></svg>';

  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
  };

  // Average under the title
  const line = document.createElement('p');
  line.className = 'rating-line'; line.id = 'ratingLine'; line.hidden = true;
  $('upd').after(line);
  function showSummary(s) {
    if (!s || s.count < 3) { line.hidden = true; return; }
    line.innerHTML = '';
    const star = document.createElement('span'); star.className = 'rl-star'; star.innerHTML = STAR;
    const t = document.createElement('span');
    t.textContent = `${s.avg.toFixed(1)} · ${s.count.toLocaleString('en-US')} ratings`;
    line.append(star, t);
    line.hidden = false;
  }

  // The popup
  const dlg = document.createElement('dialog');
  dlg.className = 'rate'; dlg.setAttribute('aria-labelledby', 'rateTitle');
  dlg.innerHTML = `
    <form id="rateForm" novalidate>
      <button type="button" class="rate-x" aria-label="Close">×</button>
      <div class="rate-body">
        <img class="rate-logo" src="favicon.svg" alt="" width="52" height="52">
        <h2 id="rateTitle">How do you like Deal Radar?</h2>
        <p class="rate-sub">Your rating helps make it better.</p>
        <div class="stars" id="stars" role="radiogroup" aria-label="Your rating">
          ${[1, 2, 3, 4, 5].map(n => `<button type="button" role="radio" aria-checked="false" aria-label="${n} star${n > 1 ? 's' : ''}, ${LABELS[n]}" data-n="${n}" tabindex="${n === 1 ? 0 : -1}">${STAR}</button>`).join('')}
        </div>
        <p class="star-label" id="starLabel" aria-live="polite">Tap a star</p>
        <label class="rate-note-label" for="rateNote">Anything to add or fix? <span>(optional)</span></label>
        <textarea id="rateNote" maxlength="500" rows="3" placeholder="e.g. add GOG deals, show prices in JOD…"></textarea>
        <p class="rate-err" id="rateErr" role="alert"></p>
        <div class="rate-actions">
          <button type="button" class="rate-later">Maybe later</button>
          <button type="submit" class="go rate-send">Send rating</button>
        </div>
      </div>
      <div class="rate-thanks" hidden>
        <div class="rate-thanks-stars" id="thanksStars"></div>
        <h2>Thank you!</h2>
        <p class="rate-sub">Your rating was saved. You can change it any time from the footer.</p>
        <button type="button" class="go rate-done">Back to the deals</button>
      </div>
    </form>`;
  document.body.append(dlg);

  // Footer button
  const openBtn = document.createElement('button');
  openBtn.type = 'button'; openBtn.className = 'rate-open'; openBtn.hidden = true;
  openBtn.innerHTML = STAR + '<span>Rate Deal Radar</span>';
  (document.querySelector('footer .foot-actions') || document.querySelector('footer .wrap'))?.append(openBtn);

  const starsEl = $('stars'), labelEl = $('starLabel'), errEl = $('rateErr');
  let chosen = 0, enabled = false, sending = false;

  function paint(n, preview) {
    [...starsEl.children].forEach((b, i) => {
      b.classList.toggle('on', i < n);
      if (!preview) { b.setAttribute('aria-checked', String(i + 1 === chosen)); b.tabIndex = (chosen ? i + 1 === chosen : i === 0) ? 0 : -1; }
    });
    labelEl.textContent = n ? LABELS[n] : 'Tap a star';
  }
  function choose(n) { chosen = n; errEl.textContent = ''; paint(n, false); }

  starsEl.addEventListener('click', e => { const b = e.target.closest('button'); if (b) choose(+b.dataset.n); });
  starsEl.addEventListener('mouseover', e => { const b = e.target.closest('button'); if (b) paint(+b.dataset.n, true); });
  starsEl.addEventListener('mouseleave', () => paint(chosen, true));
  starsEl.addEventListener('keydown', e => {
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const n = Math.min(5, Math.max(1, (chosen || 0) + step));
    choose(n); starsEl.children[n - 1].focus();
  });

  function open() {
    const prev = store.get('dr_rated');
    dlg.querySelector('.rate-body').hidden = false;
    dlg.querySelector('.rate-thanks').hidden = true;
    errEl.textContent = '';
    choose(prev?.stars || 0);
    $('rateNote').value = prev?.comment || '';
    if (!dlg.open) dlg.showModal();
    (chosen ? starsEl.children[chosen - 1] : starsEl.children[0]).focus();
  }
  function snoozeAndClose() {
    if (!store.get('dr_rated')) store.set('dr_rate_snooze', Date.now());
    if (dlg.open) dlg.close();
  }
  dlg.querySelector('.rate-x').addEventListener('click', snoozeAndClose);
  dlg.querySelector('.rate-later').addEventListener('click', snoozeAndClose);
  dlg.querySelector('.rate-done').addEventListener('click', () => dlg.close());
  dlg.addEventListener('cancel', e => { e.preventDefault(); snoozeAndClose(); });
  dlg.addEventListener('click', e => { if (e.target === dlg) snoozeAndClose(); }); // click outside the card
  openBtn.addEventListener('click', open);

  $('rateForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (sending) return;
    if (!chosen) { errEl.textContent = 'Pick a star first.'; starsEl.children[0].focus(); return; }
    const comment = $('rateNote').value.trim();
    sending = true;
    const send = dlg.querySelector('.rate-send');
    send.disabled = true; send.textContent = 'Sending…';
    try {
      const r = await fetch('/api/rating', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stars: chosen, comment }) });
      if (!r.ok) throw new Error('rating ' + r.status);
      showSummary(await r.json());
      store.set('dr_rated', { stars: chosen, comment, at: Date.now() });
      $('thanksStars').innerHTML = STAR.repeat(chosen);
      dlg.querySelector('.rate-body').hidden = true;
      dlg.querySelector('.rate-thanks').hidden = false;
      dlg.querySelector('.rate-done').focus();
    } catch {
      errEl.textContent = "Couldn't save your rating. Please try again in a minute.";
    } finally {
      sending = false; send.disabled = false; send.textContent = 'Send rating';
    }
  });

  function shouldAsk() {
    if (!enabled || dlg.open || store.get('dr_rated')) return false;
    const snoozed = store.get('dr_rate_snooze');
    if (snoozed && Date.now() - snoozed < SNOOZE_DAYS * 864e5) return false;
    if (document.visibilityState !== 'visible') return false;
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) return false; // don't interrupt typing
    return true;
  }

  // Turn ratings on only if the server has its database.
  fetch('/api/rating').then(r => r.ok ? r.json() : null).then(s => {
    if (!s) return;
    enabled = true;
    openBtn.hidden = false;
    showSummary(s);
    const snoozed = () => { const t = store.get('dr_rate_snooze'); return t && Date.now() - t < SNOOZE_DAYS * 864e5; };
    // If the visitor is typing or on another tab, try again a bit later; if they rated or said "later", stop.
    const tryAsk = () => {
      if (shouldAsk()) return open();
      if (!store.get('dr_rated') && !snoozed() && !dlg.open) setTimeout(tryAsk, 15000);
    };
    setTimeout(tryAsk, ASK_AFTER_MS);
  }).catch(() => {});
})();
