const UA = 'VLC/3.0.20 LibVLC/3.0.20';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Expose-Headers': '*',
};

export default {
  async fetch(req) {
    const me = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const target = me.searchParams.get('url');
    if (!target) return new Response('kp-proxy ok', { headers: CORS });
    if (!/^https?:\/\//i.test(target)) return new Response('bad url', { status: 400, headers: CORS });
    const raw = me.searchParams.get('raw') === '1';

    const h = { 'User-Agent': UA, 'Accept': '*/*' };
    const range = req.headers.get('Range');
    if (range) h['Range'] = range;

    let res;
    try {
      res = await fetch(target, { headers: h, redirect: 'follow' });
    } catch (e) {
      return new Response('fetch failed', { status: 502, headers: CORS });
    }

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const isM3u = ct.includes('mpegurl') || /\.m3u8?(\?|$)/i.test(res.url);

    if (isM3u) {
      const text = await res.text();
      if (raw || !/^\s*#EXTM3U/i.test(text)) {
        return new Response(text, { status: res.status, headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
      }
      const base = res.url;
      const wrap = (u) => {
        try { return me.origin + '/?url=' + encodeURIComponent(new URL(u, base).href); }
        catch (e) { return u; }
      };
      const out = text.split(/\r?\n/).map((line) => {
        const t = line.trim();
        if (!t) return line;
        if (t.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (m, u) => 'URI="' + wrap(u) + '"');
        return wrap(t);
      }).join('\n');
      return new Response(out, { status: 200, headers: { ...CORS, 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' } });
    }

    const rh = new Headers(CORS);
    ['content-type', 'content-length', 'content-range', 'accept-ranges'].forEach((k) => {
      const v = res.headers.get(k);
      if (v) rh.set(k, v);
    });
    rh.set('Cache-Control', 'no-store');
    return new Response(res.body, { status: res.status, headers: rh });
  },
}; 
