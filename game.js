// Deal Dash: a small endless runner inside Deal Radar.
// The red controller from the logo runs along; jump over crates and bugs, dodge drones,
// and grab the coins. It gets faster as you go. Best score and most coins stay saved.
// Opens from the Play button in the header, and on its own when the internet drops.
(() => {
  // ---------- tuning ----------
  const H = 240;                 // world height in game units (the canvas scales to fit)
  const GROUND = 200;            // y of the ground line
  const GRAVITY = 2300;
  const JUMP_SPEED = 760;        // full jump when the button is held
  const SHORT_JUMP = 330;        // letting go early cuts the jump to this
  const START_SPEED = 330, MAX_SPEED = 780, SPEED_UP = 7; // units per second, and per second gained
  const DRONES_FROM = 350;       // score after which drones appear
  const COIN_R = 9;
  const PLAYER = { x: 70, w: 46, h: 42 };

  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
  };

  // ---------- window ----------
  const dlg = document.createElement('dialog');
  dlg.className = 'game-dlg';
  dlg.setAttribute('aria-labelledby', 'gameTitle');
  dlg.innerHTML = `
    <div class="game-top">
      <div>
        <h2 id="gameTitle">Deal Dash</h2>
        <p class="game-sub" id="gameSub">Jump over the obstacles and grab the coins.</p>
      </div>
      <button type="button" class="game-x" aria-label="Close game">×</button>
    </div>
    <div class="game-stage"><canvas id="gameCanvas" aria-label="Deal Dash game. Press space or tap to jump."></canvas></div>
    <form class="lb-form" id="lbForm" hidden novalidate>
      <label for="lbName">You made the top 3! Your name for the podium:</label>
      <div class="lb-row">
        <input id="lbName" maxlength="16" autocomplete="nickname" placeholder="Your name">
        <button type="submit" class="go">Save</button>
      </div>
      <p class="lb-err" id="lbErr" role="alert"></p>
    </form>
    <section class="podium-wrap" id="podiumWrap" hidden aria-labelledby="podiumTitle">
      <h3 id="podiumTitle">Top players</h3>
      <div class="podium" id="podium"></div>
    </section>
    <p class="game-help"><span class="key">Space</span> or <span class="key">↑</span> to jump · hold for a higher jump · on a phone, tap the game</p>`;
  document.body.append(dlg);
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch) dlg.querySelector('.game-help').textContent = 'Tap the game to jump · hold for a higher jump';
  const canvas = dlg.querySelector('#gameCanvas');
  const ctx = canvas.getContext('2d');
  const sub = dlg.querySelector('#gameSub');

  // ---------- state ----------
  let W = 720, scale = 1, dpr = 1;
  let state = 'ready';           // ready | running | over
  let player, obstacles, coins, bits, speed, dist, coinCount, nextSpawn, holdJump, t, flash, lastTime, raf;
  let runStart = 0;
  let best = Number(store.get('dr_game_best')) || 0;
  let bestCoins = Number(store.get('dr_game_coins')) || 0;
  let colors = {};

  function readColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = n => cs.getPropertyValue(n).trim();
    colors = { bg: v('--surf') || '#fff', ink: v('--ink') || '#15161c', mute: v('--mute') || '#777', line: v('--line') || '#ddd', red: v('--red') || '#e2321f', yel: '#ffcf2e' };
  }

  function resize() {
    const box = canvas.parentElement.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(box.width * dpr);
    canvas.height = Math.round(box.height * dpr);
    scale = box.height / H;
    W = box.width / scale;
  }

  function reset() {
    player = { y: GROUND - PLAYER.h, vy: 0, onGround: true, run: 0 };
    obstacles = []; coins = []; bits = [];
    speed = START_SPEED; dist = 0; coinCount = 0; t = 0; flash = 0;
    nextSpawn = W * 0.9;
    holdJump = false;
  }

  // ---------- spawning ----------
  const rand = (a, b) => a + Math.random() * (b - a);
  const score = () => Math.floor(dist / 10);

  function spawn() {
    const x = W + 40;
    const roll = Math.random();
    let ob;
    if (score() > DRONES_FROM && roll < 0.22) {
      ob = { type: 'drone', x, y: GROUND - 104, w: 40, h: 22 };
      // coins to grab by staying on the ground under the drone
      for (let i = 0; i < 3; i++) coins.push({ x: x + i * 24, y: GROUND - 18, got: false });
    } else if (roll < 0.55) {
      const tall = Math.random() < 0.4;
      ob = { type: 'crate', x, y: GROUND - (tall ? 58 : 30), w: 30, h: tall ? 58 : 30, tall };
    } else if (roll < 0.75) {
      ob = { type: 'crate2', x, y: GROUND - 30, w: 58, h: 30 };
    } else {
      ob = { type: 'bug', x, y: GROUND - 22, w: 34, h: 22 };
    }
    obstacles.push(ob);

    // Coin patterns
    const p = Math.random();
    if (ob.type !== 'drone' && p < 0.55) {
      // an arc over the obstacle: grab them by jumping
      const mid = ob.x + ob.w / 2, top = ob.y - 48;
      for (let i = -2; i <= 2; i++) coins.push({ x: mid + i * 26, y: top + i * i * 7, got: false });
    } else if (p < 0.8) {
      // a short row on the ground before the obstacle
      for (let i = 0; i < 4; i++) coins.push({ x: ob.x - 150 + i * 26, y: GROUND - 18, got: false });
    }
    // Gap to the next obstacle grows with speed so it stays fair
    nextSpawn = rand(speed * 0.75, speed * 1.45) + ob.w;
  }

  // ---------- update ----------
  function jump() {
    if (state === 'ready') return start();
    if (state === 'over') { if (t > 0.45) start(); return; }
    if (player.onGround) {
      player.vy = -JUMP_SPEED;
      player.onGround = false;
      holdJump = true;
    }
  }
  function release() {
    holdJump = false;
    if (state === 'running' && player.vy < -SHORT_JUMP) player.vy = -SHORT_JUMP;
  }

  function start() {
    reset();
    state = 'running';
    runStart = performance.now();
    lbForm.hidden = true;
    sub.textContent = 'Jump over the obstacles and grab the coins.';
    lastTime = performance.now();
  }

  function over() {
    state = 'over';
    t = 0;
    const s = score();
    const newBest = s > best;
    if (newBest) { best = s; store.set('dr_game_best', best); }
    if (coinCount > bestCoins) { bestCoins = coinCount; store.set('dr_game_coins', bestCoins); }
    sub.textContent = newBest ? `New best score: ${s}!` : `Score ${s} · ${plural(coinCount, 'coin')}`;
    offerPodium(s, coinCount, performance.now() - runStart);
    for (let i = 0; i < 14; i++) bits.push({ x: PLAYER.x + PLAYER.w / 2, y: player.y + PLAYER.h / 2, vx: rand(-260, 260), vy: rand(-520, -120), life: 1, c: i % 2 ? colors.red : colors.yel });
  }

  const hit = (a, b, pad = 6) => a.x + pad < b.x + b.w && a.x + a.w - pad > b.x && a.y + pad < b.y + b.h && a.y + a.h - pad > b.y;

  function update(dt) {
    t += dt;
    if (flash > 0) flash -= dt;
    // particles keep moving after game over
    for (const b of bits) { b.vy += GRAVITY * 0.6 * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt * 0.9; }
    bits = bits.filter(b => b.life > 0);
    if (state !== 'running') return;

    speed = Math.min(MAX_SPEED, speed + SPEED_UP * dt);
    const dx = speed * dt;
    const before = score();
    dist += dx;
    if (Math.floor(score() / 250) > Math.floor(before / 250)) flash = 0.6;

    // player
    player.vy += GRAVITY * dt;
    player.y += player.vy * dt;
    if (player.y >= GROUND - PLAYER.h) { player.y = GROUND - PLAYER.h; player.vy = 0; player.onGround = true; }
    player.run += dt * speed / 40;

    // world
    nextSpawn -= dx;
    if (nextSpawn <= 0) spawn();
    for (const o of obstacles) o.x -= dx;
    for (const c of coins) c.x -= dx;
    obstacles = obstacles.filter(o => o.x + o.w > -20);
    coins = coins.filter(c => c.x > -20 && !c.gone);

    const box = { x: PLAYER.x, y: player.y, w: PLAYER.w, h: PLAYER.h };
    for (const c of coins) {
      if (!c.got && Math.abs(c.x - (box.x + box.w / 2)) < box.w / 2 + COIN_R - 2 && c.y > box.y - COIN_R && c.y < box.y + box.h + COIN_R) {
        c.got = true; c.gone = true; coinCount++;
        for (let i = 0; i < 5; i++) bits.push({ x: c.x, y: c.y, vx: rand(-120, 120), vy: rand(-260, -80), life: 0.6, c: colors.yel });
      }
    }
    for (const o of obstacles) if (hit(box, o, o.type === 'drone' ? 4 : 7)) return over();
  }

  // ---------- drawing ----------
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  function drawPlayer() {
    const x = PLAYER.x, y = player.y;
    const air = !player.onGround;
    const step = Math.sin(player.run * 2.2);
    ctx.save();
    // legs
    ctx.strokeStyle = colors.ink; ctx.lineWidth = 4; ctx.lineCap = 'round';
    const legY = y + 30;
    const a = air ? 0.5 : step, b2 = air ? -0.5 : -step;
    ctx.beginPath(); ctx.moveTo(x + 15, legY); ctx.lineTo(x + 15 + a * 6, y + PLAYER.h - 1); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + 31, legY); ctx.lineTo(x + 31 + b2 * 6, y + PLAYER.h - 1); ctx.stroke();
    // body: the logo controller, tilted a little when jumping
    ctx.translate(x + PLAYER.w / 2, y + 17);
    ctx.rotate(air ? Math.max(-0.25, Math.min(0.25, player.vy / 2600)) : step * 0.03);
    ctx.fillStyle = colors.red;
    ctx.beginPath();
    ctx.moveTo(-15, -12); ctx.lineTo(15, -12);
    ctx.quadraticCurveTo(23, -12, 24, -2); ctx.lineTo(25, 9);
    ctx.quadraticCurveTo(26, 17, 18, 14); ctx.lineTo(13, 8); ctx.lineTo(-13, 8); ctx.lineTo(-18, 14);
    ctx.quadraticCurveTo(-26, 17, -25, 9); ctx.lineTo(-24, -2);
    ctx.quadraticCurveTo(-23, -12, -15, -12); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(-15, -2); ctx.lineTo(-7, -2); ctx.moveTo(-11, -6); ctx.lineTo(-11, 2); ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(9, -5, 2.4, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.arc(14, 0, 2.4, 0, 7); ctx.fill();
    // the little yellow price tag on top
    ctx.rotate(0.25);
    ctx.fillStyle = colors.yel;
    ctx.beginPath(); ctx.moveTo(9, -22); ctx.lineTo(22, -22); ctx.lineTo(22, -12); ctx.lineTo(9, -12); ctx.lineTo(5, -17); ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  function drawObstacle(o) {
    ctx.save();
    if (o.type === 'crate' || o.type === 'crate2') {
      const boxes = o.type === 'crate2' ? [[o.x, o.y, 29, 30], [o.x + 29, o.y, 29, 30]]
        : o.tall ? [[o.x, o.y + 28, 30, 30], [o.x + 2, o.y, 26, 28]] : [[o.x, o.y, 30, 30]];
      for (const [bx, by, bw, bh] of boxes) {
        ctx.fillStyle = '#b8743a'; roundRect(bx, by, bw, bh, 3); ctx.fill();
        ctx.strokeStyle = '#7d4a1f'; ctx.lineWidth = 2; roundRect(bx + 1, by + 1, bw - 2, bh - 2, 3); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(bx + 4, by + 4); ctx.lineTo(bx + bw - 4, by + bh - 4); ctx.moveTo(bx + bw - 4, by + 4); ctx.lineTo(bx + 4, by + bh - 4); ctx.stroke();
      }
    } else if (o.type === 'bug') {
      const wob = Math.sin(t * 18) * 1.5;
      ctx.fillStyle = '#7a3fc4';
      ctx.beginPath(); ctx.ellipse(o.x + 17, o.y + 13, 16, 10, 0, 0, 7); ctx.fill();
      ctx.strokeStyle = '#4b2280'; ctx.lineWidth = 2.5; ctx.lineCap = 'round';
      for (const lx of [8, 17, 26]) { ctx.beginPath(); ctx.moveTo(o.x + lx, o.y + 19); ctx.lineTo(o.x + lx + wob, o.y + 23); ctx.stroke(); }
      ctx.beginPath(); ctx.moveTo(o.x + 5, o.y + 7); ctx.lineTo(o.x - 1, o.y); ctx.moveTo(o.x + 9, o.y + 5); ctx.lineTo(o.x + 6, o.y - 2); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(o.x + 7, o.y + 11, 3, 0, 7); ctx.fill();
      ctx.fillStyle = '#15161c'; ctx.beginPath(); ctx.arc(o.x + 6, o.y + 11, 1.5, 0, 7); ctx.fill();
    } else if (o.type === 'drone') {
      const spin = Math.sin(t * 40) * 9;
      ctx.fillStyle = colors.ink;
      roundRect(o.x + 6, o.y + 8, 28, 12, 5); ctx.fill();
      ctx.fillRect(o.x + 2, o.y + 5, 36, 3);
      ctx.strokeStyle = colors.mute; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(o.x + 5 - spin, o.y + 3); ctx.lineTo(o.x + 5 + spin, o.y + 3); ctx.moveTo(o.x + 35 - spin, o.y + 3); ctx.lineTo(o.x + 35 + spin, o.y + 3); ctx.stroke();
      ctx.fillStyle = t % 0.5 < 0.25 ? colors.red : '#ff9b8c';
      ctx.beginPath(); ctx.arc(o.x + 20, o.y + 14, 3, 0, 7); ctx.fill();
    }
    ctx.restore();
  }

  function drawCoin(c) {
    const bob = Math.sin(t * 5 + c.x * 0.05) * 2;
    const squash = Math.abs(Math.cos(t * 4 + c.x * 0.03)) * 0.55 + 0.45; // spinning look
    ctx.save();
    ctx.translate(c.x, c.y + bob);
    ctx.scale(squash, 1);
    ctx.fillStyle = '#e0a800'; ctx.beginPath(); ctx.arc(0, 0, COIN_R, 0, 7); ctx.fill();
    ctx.fillStyle = colors.yel; ctx.beginPath(); ctx.arc(0, 0, COIN_R - 2.5, 0, 7); ctx.fill();
    ctx.fillStyle = '#9a6b00'; ctx.font = '800 11px Rubik, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('$', 0, 1);
    ctx.restore();
  }

  function drawBackdrop() {
    ctx.fillStyle = colors.bg; ctx.fillRect(0, 0, W, H);
    // faint price tags drifting slowly, for depth
    ctx.save(); ctx.globalAlpha = 0.06; ctx.fillStyle = colors.ink;
    for (let i = 0; i < 6; i++) {
      const span = W + 120;
      const x = ((i * 157 - dist * 0.15) % span + span) % span - 60;
      const y = 30 + (i * 37) % 90;
      ctx.beginPath(); ctx.moveTo(x + 10, y); ctx.lineTo(x + 48, y); ctx.lineTo(x + 48, y + 18); ctx.lineTo(x + 10, y + 18); ctx.lineTo(x, y + 9); ctx.closePath(); ctx.fill();
    }
    ctx.restore();
    // ground
    ctx.strokeStyle = colors.ink; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, GROUND + 0.5); ctx.lineTo(W, GROUND + 0.5); ctx.stroke();
    ctx.strokeStyle = colors.line; ctx.lineWidth = 2;
    for (let i = 0; i < W / 40 + 2; i++) {
      const x = ((i * 40 - dist) % (W + 80) + W + 80) % (W + 80) - 40;
      ctx.beginPath(); ctx.moveTo(x, GROUND + 10 + (i % 3) * 7); ctx.lineTo(x + 10 + (i % 2) * 8, GROUND + 10 + (i % 3) * 7); ctx.stroke();
    }
  }

  function drawHud() {
    ctx.save();
    ctx.font = '700 15px Rubik, system-ui, sans-serif'; ctx.textBaseline = 'top';
    ctx.textAlign = 'right';
    const s = String(score()).padStart(5, '0');
    ctx.fillStyle = flash > 0 && Math.floor(flash * 8) % 2 ? colors.red : colors.ink;
    ctx.fillText(s, W - 14, 12);
    ctx.fillStyle = colors.mute;
    ctx.fillText(`Best ${String(best).padStart(5, '0')}`, W - 78, 12);
    // coins
    ctx.textAlign = 'left';
    drawCoin({ x: 24, y: 20 });
    ctx.fillStyle = colors.ink;
    ctx.fillText(`× ${coinCount}`, 38, 12);
    ctx.restore();
  }

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  // Messages sit on a soft panel so coins and crates behind them don't get in the way.
  function centerText(lines) {
    lines = lines.filter(l => l[0]);
    ctx.save(); ctx.textAlign = 'center'; ctx.fillStyle = colors.ink;
    const pw = Math.min(W - 24, 420), ph = 26 + lines.length * 30;
    ctx.globalAlpha = 0.92; ctx.fillStyle = colors.bg;
    roundRect(W / 2 - pw / 2, 40, pw, ph, 14); ctx.fill();
    ctx.globalAlpha = 1; ctx.strokeStyle = colors.line; ctx.lineWidth = 1.5; ctx.stroke();
    lines.forEach(([txt, size, weight, color], i) => {
      ctx.font = `${weight} ${size}px Rubik, system-ui, sans-serif`;
      ctx.fillStyle = color || colors.ink;
      ctx.fillText(txt, W / 2, 72 + i * 30);
    });
    ctx.restore();
  }

  function draw() {
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
    drawBackdrop();
    for (const c of coins) if (!c.got) drawCoin(c);
    for (const o of obstacles) drawObstacle(o);
    if (state !== 'over' || bits.length) { if (state !== 'over') drawPlayer(); }
    for (const b of bits) { ctx.globalAlpha = Math.max(0, b.life); ctx.fillStyle = b.c; ctx.fillRect(b.x - 3, b.y - 3, 6, 6); }
    ctx.globalAlpha = 1;
    drawHud();
    if (state === 'ready') centerText([["Deal Dash", 28, 900], [`${touch ? 'Tap' : 'Press Space'} to start`, 15, 500, colors.mute]]);
    if (state === 'over') centerText([["Game over", 28, 900, colors.red], [`Score ${score()}  ·  ${plural(coinCount, 'coin')}`, 16, 700], [best ? `Best ${best}  ·  most coins ${bestCoins}` : '', 14, 500, colors.mute], [`${touch ? 'Tap' : 'Press Space'} to play again`, 14, 500, colors.mute]]);
  }

  // ---------- loop ----------
  function frame(now) {
    const dt = Math.min(0.033, (now - (lastTime || now)) / 1000);
    lastTime = now;
    update(dt);
    draw();
    raf = dlg.open ? requestAnimationFrame(frame) : 0;
  }

  // ---------- controls ----------
  const JUMP_KEYS = [' ', 'Spacebar', 'ArrowUp', 'w', 'W'];
  dlg.addEventListener('keydown', e => {
    if (!JUMP_KEYS.includes(e.key) || e.repeat) return;
    if (e.target.closest('button, input, textarea, form')) return; // let buttons and the name box work normally
    e.preventDefault(); jump();
  });
  dlg.addEventListener('keyup', e => { if (JUMP_KEYS.includes(e.key)) release(); });
  canvas.addEventListener('pointerdown', e => { e.preventDefault(); canvas.focus?.(); jump(); });
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('contextmenu', e => e.preventDefault());

  function open(reason) {
    readColors();
    if (!dlg.open) dlg.showModal();
    resize();
    if (state === 'running') state = 'ready'; // never resume mid-run without warning
    reset();
    state = 'ready';
    sub.textContent = reason === 'offline'
      ? "You're offline. Play Deal Dash until the internet is back."
      : 'Jump over the obstacles and grab the coins.';
    lbForm.hidden = true; pending = null;
    loadTop();
    canvas.tabIndex = 0; canvas.focus();
    lastTime = performance.now();
    if (!raf) raf = requestAnimationFrame(frame);
  }
  function close() { if (dlg.open) dlg.close(); }
  dlg.querySelector('.game-x').addEventListener('click', close);
  dlg.addEventListener('close', () => { if (raf) cancelAnimationFrame(raf); raf = 0; if (state === 'running') state = 'ready'; });
  dlg.addEventListener('click', e => { if (e.target === dlg) close(); });
  window.addEventListener('resize', () => { if (dlg.open) resize(); });
  new MutationObserver(readColors).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  document.addEventListener('visibilitychange', () => { if (document.hidden && state === 'running') { state = 'ready'; sub.textContent = `Paused. ${touch ? 'Tap' : 'Press Space'} to start a new run.`; } });

  // ---------- leaderboard (top 3 podium, shared by every visitor) ----------
  const lbForm = dlg.querySelector('#lbForm'), lbName = dlg.querySelector('#lbName'), lbErr = dlg.querySelector('#lbErr');
  const podiumWrap = dlg.querySelector('#podiumWrap'), podiumEl = dlg.querySelector('#podium');
  let top = [], lbOn = false, pending = null;

  function renderPodium() {
    const myName = store.get('dr_game_name') || '';
    podiumEl.innerHTML = '';
    // left to right: 2nd, 1st, 3rd
    for (const place of [2, 1, 3]) {
      const e = top[place - 1];
      const col = document.createElement('div');
      col.className = `pod pod-${place}` + (e && myName && e.name === myName ? ' pod-me' : '');
      const who = document.createElement('div'); who.className = 'pod-who';
      const name = document.createElement('span'); name.className = 'pod-name';
      name.textContent = e ? e.name : 'Free spot';
      const sc = document.createElement('span'); sc.className = 'pod-score';
      sc.textContent = e ? `${e.score.toLocaleString("en-US")} pts · ${plural(e.coins, "coin")}` : "Be the one";
      who.append(name, sc);
      const block = document.createElement('div'); block.className = 'pod-block';
      block.innerHTML = `<span>${place}</span>`;
      col.append(who, block);
      podiumEl.append(col);
    }
    podiumWrap.hidden = !lbOn;
  }

  async function loadTop() {
    try {
      const r = await fetch('/api/scores');
      if (!r.ok) throw 0;
      top = (await r.json()).top || [];
      lbOn = true;
    } catch { lbOn = false; }
    renderPodium();
  }

  // After a run: if the score makes the top 3, ask for a name.
  function offerPodium(score, coins, ms) {
    if (!lbOn || score < 1) return;
    const makesIt = top.length < 3 || score > top[top.length - 1].score;
    if (!makesIt) return;
    pending = { score, coins, ms: Math.round(ms) };
    lbErr.textContent = '';
    lbName.value = store.get('dr_game_name') || '';
    lbForm.hidden = false;
  }

  lbForm.addEventListener('submit', async e => {
    e.preventDefault();
    if (!pending) return;
    const name = lbName.value.replace(/\s+/g, ' ').trim();
    if (name.length < 2) { lbErr.textContent = 'Type a name with at least 2 letters.'; lbName.focus(); return; }
    const btn = lbForm.querySelector('button');
    btn.disabled = true; btn.textContent = 'Saving…';
    try {
      const r = await fetch('/api/scores', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, ...pending }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        lbErr.textContent = data.error === 'bad_name' ? 'Use 2 to 16 letters or numbers, no links.'
          : data.error === 'too_fast' ? 'Wait a few seconds and try again.'
          : "Couldn't save your score. Try again in a minute.";
        return;
      }
      store.set('dr_game_name', name);
      top = data.top || top;
      pending = null;
      lbForm.hidden = true;
      sub.textContent = `Saved! You're on the podium, ${name}.`;
      renderPodium();
      canvas.focus();
    } catch {
      lbErr.textContent = "Couldn't save your score. Try again in a minute.";
    } finally {
      btn.disabled = false; btn.textContent = 'Save';
    }
  });
  lbName.addEventListener('input', () => { lbErr.textContent = ''; });

  // ---------- ways in ----------
  const hookButton = () => document.getElementById('playBtn')?.addEventListener('click', () => open('button'));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hookButton); else hookButton();
  // Like Chrome: when the internet drops, the game shows up by itself.
  window.addEventListener('offline', () => { if (!document.querySelector('dialog[open]')) open('offline'); });
  window.addEventListener('online', () => { if (dlg.open && state !== 'running') sub.textContent = "You're back online. The deals are waiting when you're done."; });
  window.DealDash = { open };
})();
