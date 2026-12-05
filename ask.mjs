// AI briefing and questions. Needs the ANTHROPIC_API_KEY environment variable on Netlify.
// Without it, returns 501 and the site falls back to its built-in summary.
const MODEL = 'claude-haiku-5-5';

export default async (req) => {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return Response.json({ error: 'AI not configured' }, { status: 501 });
  if (req.method !== 'POST') return Response.json({ error: 'POST only' }, { status: 405 });

  let body;
  try { body = await req.json(); } catch { return Response.json({ error: 'bad json' }, { status: 400 }); }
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
    if (!r.ok) return Response.json({ error: 'upstream ' + r.status }, { status: 502 });
    const data = await r.json();
    const text = (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('').trim();
    return Response.json({ text });
  } catch {
    return Response.json({ error: 'failed' }, { status: 502 });
  }
};
