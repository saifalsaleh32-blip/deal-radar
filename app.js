// Deal Radar: live Steam deals straight from Steam, Epic and EA deals from CheapShark,
// Epic free games, and an AI briefing.
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // CheapShark store ids: 1 = Steam, 25 = Epic Games Store, 8 = Origin / EA app
  // CheapShark store ids: 1 Steam, 25 Epic Games Store, 31 Blizzard / Battle.net, 8 Origin / EA app
  const STORES = { 1: { key: 'steam', name: 'Steam' }, 25: { key: 'epic', name: 'Epic Games' }, 31: { key: 'battlenet', name: 'Battle.net' }, 8: { key: 'ea', name: 'EA' } };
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

  async function loadDeals() {
    const [steam, epic, bnet, ea] = await Promise.allSettled([steamPage(0), loadEpic(), loadStore('31'), loadStore('8')]);
    let list = [];
    if (steam.status === 'fulfilled') {
      steamDirect = true;
      steamTotal = steam.value.total;
      steamNext = steam.value.next || STEAM_PAGE;
      list = steam.value.items.map(steamItem);
    } else {
      // Steam didn't answer: fall back to CheapShark's Steam deals, then check prices with Steam.
      try { list = await localSteamPrices(await loadStore('1')); } catch { list = []; }
    }
    for (const r of [epic, bnet, ea]) if (r.status === 'fulfilled') list.push(...r.value);
    deals = dedupe(list);
    if (!deals.length) throw new Error('no deals');
  }

  // Searches every deal by name: Steam directly, Epic and EA through CheapShark.
  async function searchDeals(q) {
    const [steam, other] = await Promise.allSettled([
      steamPage(0, q),
      fetch(`https://www.cheapshark.com/api/1.0/deals?storeID=${steamDirect ? '25,31,8' : '1,25,31,8'}&onSale=1&pageSize=60&title=${encodeURIComponent(q)}`)
        .then(r => r.ok ? r.json() : [])
    ]);
    const steamList = steam.status === 'fulfilled' ? steam.value.items.map(steamItem) : [];
    let otherList = other.status === 'fulfilled' ? other.value.map(mapRow).filter(d => d && d.pct >= 10 && d.sale > 0) : [];
    otherList = await localSteamPrices(otherList);
    return dedupe([...steamList, ...otherList]);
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
  function render() {
    const counts = {};
    for (const s of Object.values(STORES)) counts[s.key] = deals.filter(d => d.store === s.key).length;
    if (steamDirect) counts.steam = Math.max(counts.steam, steamTotal);
    counts.all = counts.steam + counts.epic + counts.battlenet + counts.ea;
    const fmtN = n => n.toLocaleString('en-US');
    const best = deals.reduce((a, d) => Math.max(a, d.pct), 0);
    const under5 = deals.filter(d => d.sale <= 5).length;
    const nowFree = freeGames.filter(g => g.status === 'now').length;
    $('upd').textContent = `Live · ${fmtN(counts.all)} deals · updated ${new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
    $('stats').innerHTML = [[fmtN(counts.all), 'deals'], [best + '%', 'best cut'], [under5, 'under $5'], [nowFree, 'free on Epic']]
      .map(([n, l]) => `<div class="stat"><strong>${esc(n)}</strong><span>${esc(l)}</span></div>`).join('');

    $('seg').innerHTML = ['all', 'steam', 'epic', 'battlenet', 'ea'].filter(k => k === 'all' || counts[k] > 0).map(k =>
      `<button type="button" data-s="${k}" aria-pressed="${store === k}">${k === 'all' ? 'All stores' : Object.values(STORES).find(s => s.key === k).name} (${fmtN(counts[k])})</button>`).join('');

    const top = [...deals].sort((a, b) => b.pct - a.pct).slice(0, 6);
    $('bars').innerHTML = top.map(d => `<div class="bar"><div><div class="lab">${esc(d.title)}</div><div class="trk"><div class="fil" style="width:${d.pct}%"></div></div></div><div class="pct">-${d.pct}%</div></div>`).join('');

    renderFree();
    renderGrid();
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
    let list = query ? dedupe([...deals.filter(d => d.title.toLowerCase().includes(query)), ...searchResults]) : deals;
    if (store !== 'all') list = list.filter(d => d.store === store);
    const cmp = { popular: (a, b) => (b.count - a.count) || (b.score - a.score) || (b.rating - a.rating), rating: (a, b) => b.rating - a.rating, pct: (a, b) => b.pct - a.pct, price: (a, b) => a.sale - b.sale, score: (a, b) => (b.score || b.steamPct) - (a.score || a.steamPct) }[sortBy];
    return [...list].sort(cmp);
  }

  function renderGrid() {
    const list = filtered();
    if (!list.length) {
      $('grid').innerHTML = `<div class="empty">${searching ? 'Searching all deals…' : query ? 'No deals on this game right now.' : 'No deals match. Try another store.'}</div>`;
      $('more')?.remove(); return;
    }
    $('grid').innerHTML = list.slice(0, shown).map(card).join('');
    $('more')?.remove();
    // More deals can be fetched while browsing (not searching): Steam from Steam, Epic from CheapShark.
    const steamLeft = steamDirect && steamNext < steamTotal && !query && (store === 'all' || store === 'steam');
    const epicLeft = !epicDone && !query && (store === 'all' || store === 'epic');
    if (list.length > shown || steamLeft || epicLeft) {
      const b = document.createElement('button');
      b.id = 'more'; b.className = 'more'; b.textContent = 'Show more';
      b.onclick = async () => {
        shown += PAGE;
        if ((steamLeft || epicLeft) && shown > list.length - PAGE) {
          b.disabled = true; b.textContent = 'Loading more deals…';
          await Promise.all([steamLeft ? moreSteam() : null, epicLeft ? moreEpic() : null]);
          render();
        } else renderGrid();
      };
      $('grid').after(b);
    }
  }

  function card(d) {
    const s = Object.values(STORES).find(x => x.key === d.store);
    const review = d.score ? `Metacritic ${d.score}` : d.steamText ? `${d.steamText} (${d.steamPct}%)` : '';
    return `<a class="card" href="${esc(d.url)}" target="_blank" rel="noopener">
      <div class="img"><img src="${esc(safe(d.img))}" alt="" loading="lazy" data-fallback="${esc(safe(d.thumb))}"></div>
      <div class="tag">-${d.pct}%</div>
      <div class="body">
        <span class="store s-${d.store}">${esc(s.name)}</span>
        <h3>${esc(d.title)}</h3>
        ${review ? `<div class="meta">${esc(review)}</div>` : ''}
        <div class="price"><strong>${esc(saleTxt(d))}</strong><s>${esc(normTxt(d))}</s></div>
        <div class="where">${d.local ? 'Price in your region' : 'US price, may differ in your region'}</div>
      </div>
    </a>`;
  }

  const safe = u => /^https:\/\//.test(u || '') ? u : '';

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
  $('sort').addEventListener('change', e => { sortBy = e.target.value; shown = PAGE; renderGrid(); });
  // Search: shows matches already loaded right away, then asks CheapShark for every deal with that name.
  let searchResults = [], searching = false, searchTimer = 0, searchToken = 0;
  $('search').addEventListener('input', e => {
    query = e.target.value.trim().toLowerCase(); shown = PAGE;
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
    if (!r.ok) throw new Error('ai ' + r.status);
    return (await r.json()).text;
  }

  // Summary written in the browser, used when no AI key is set.
  function localBrief() {
    const byPct = [...deals].sort((a, b) => b.pct - a.pct);
    const byRating = [...deals].sort((a, b) => b.rating - a.rating);
    const pick = [...deals].sort((a, b) => (b.score || b.steamPct) * b.pct - (a.score || a.steamPct) * a.pct)[0], deep = byPct[0];
    const now = freeGames.filter(g => g.status === 'now');
    const parts = [];
    if (pick) parts.push(`Best value right now: ${pick.title} on ${storeName(pick)} for ${saleTxt(pick)} (${pick.pct}% off).`);
    if (deep && deep !== pick) parts.push(`Deepest cut: ${deep.title}, down ${deep.pct}% to ${saleTxt(deep)}.`);
    const cheap = byRating.filter(d => d.sale <= 10 && d !== pick).slice(0, 3).map(d => `${d.title} (${saleTxt(d)})`);
    if (cheap.length) parts.push(`Under $10 worth a look: ${cheap.join(', ')}.`);
    if (now.length) parts.push(`Free on Epic: ${now.map(g => g.title).join(' and ')}, claim before ${fmtDate(now[0].end)}.`);
    return parts.join(' ');
  }
  const storeName = d => Object.values(STORES).find(s => s.key === d.store).name;

  async function brief() {
    const box = $('briefText');
    try { box.textContent = await callAI({ mode: 'brief', deals: dealText() }); }
    catch { box.textContent = localBrief(); }
    box.classList.remove('wait');
  }

  async function ask(q) {
    q = q.trim(); if (!q) return;
    const out = $('ans'); out.hidden = false;
    if (!aiOn) { out.textContent = 'The AI assistant is not set up yet. Add an ANTHROPIC_API_KEY to the site (see README) to ask questions.'; return; }
    out.textContent = 'Thinking…';
    try { out.textContent = await callAI({ mode: 'question', question: q, deals: dealText() }); }
    catch { out.textContent = aiOn ? 'Couldn\'t answer right now. Try again in a minute.' : 'The AI assistant is not set up yet. Add an ANTHROPIC_API_KEY to the site (see README) to ask questions.'; }
  }
  $('askForm').addEventListener('submit', e => { e.preventDefault(); ask($('q').value); });
  $('chips').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $('q').value = b.textContent; ask(b.textContent); });

  // ---------- start ----------
  (async () => {
    try {
      await Promise.all([loadDeals(), loadFree()]);
      render();
      brief();
    } catch (err) {
      $('upd').textContent = 'Couldn\'t load deals right now.';
      $('grid').innerHTML = '<div class="empty">The deals service didn\'t answer. Refresh the page in a minute.</div>';
      $('briefText').textContent = '';
    }
  })();
})();
