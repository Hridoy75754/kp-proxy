/* KP Live TV stream proxy — Node.js version (for Render, Koyeb, a VPS, etc.).
   Works with links that redirect to a raw IP address and servers that only accept VLC.
   Usage: https://YOUR-APP.onrender.com/?url=<encoded stream url>   (add &debug=1 to see the upstream answer) */
const http = require('http');
const { Readable } = require('stream');

const VLC_UA = 'VLC/3.0.20 LibVLC/3.0.20';
const PORT = process.env.PORT || 3000;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type, Accept-Ranges',
  'Access-Control-Max-Age': '86400'
};

function blockedHost(h) {
  if (process.env.ALLOW_PRIVATE === '1') return false;
  h = h.toLowerCase();
  return h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') ||
    /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === '[::1]';
}

function rewritePlaylist(text, baseUrl, proxyBase) {
  const wrap = u => { let abs; try { abs = new URL(u, baseUrl).href } catch (e) { return u } return proxyBase + '/?url=' + encodeURIComponent(abs) };
  return text.split(/\r?\n/).map(line => {
    const t = line.trim();
    if (!t) return line;
    if (t[0] === '#') return line.replace(/URI="([^"]+)"/g, (m, u) => 'URI="' + wrap(u) + '"');
    return wrap(t);
  }).join('\n');
}

http.createServer(async (req, res) => {
  const send = (code, body, extra) => { res.writeHead(code, { ...CORS, ...(extra || {}) }); res.end(body) };
  if (req.method === 'OPTIONS') return send(204);
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Method not allowed');

  const proto = req.headers['x-forwarded-proto'] || 'http';
  const self = new URL(req.url, proto + '://' + req.headers.host);
  const target = self.searchParams.get('url');
  if (!target) return send(200, 'KP stream proxy is running. Use /?url=<stream url>');

  let t;
  try { t = new URL(target) } catch (e) { return send(400, 'Bad url') }
  if (!/^https?:$/.test(t.protocol) || blockedHost(t.hostname)) return send(403, 'Not allowed');

  const headers = { 'User-Agent': VLC_UA, 'Accept': '*/*' };
  if (req.headers.range) headers.Range = req.headers.range;

  const ac = new AbortController();
  res.on('close', () => ac.abort());          // viewer left: stop pulling the stream (saves bandwidth)

  let up;
  try { up = await fetch(t.href, { method: req.method, headers, redirect: 'follow', signal: ac.signal }) }
  catch (e) { return send(502, 'Upstream unreachable: ' + (e && e.message || e)) }

  const type = (up.headers.get('content-type') || '').toLowerCase();
  const finalUrl = up.url || t.href;

  if (self.searchParams.get('debug')) {
    const hdr = {}; up.headers.forEach((v, k) => { hdr[k] = v });
    let first = '';
    try { const rd = up.body.getReader(); const { value } = await rd.read(); if (value) first = Array.from(value.slice(0, 16)).map(x => x.toString(16).padStart(2, '0')).join(' '); rd.cancel() } catch (e) { first = 'read error: ' + e }
    return send(200, JSON.stringify({ status: up.status, finalUrl, headers: hdr, firstBytesHex: first, note: 'MPEG-TS should start with 47 ...' }, null, 2), { 'Content-Type': 'application/json' });
  }

  const out = { ...CORS, 'Cache-Control': 'no-store' };
  const isPlaylist = /mpegurl|m3u/.test(type) || /\.m3u8?(\?|$)/i.test(finalUrl);
  // ?raw=1 (admin playlist import): return the text exactly as the server sent it
  if (self.searchParams.get('raw') && req.method === 'GET') { res.writeHead(up.status, { ...out, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(await up.text()) }
  if (isPlaylist && req.method === 'GET') {
    const body = await up.text();
    if (body.trimStart().startsWith('#EXTM3U')) {
      res.writeHead(up.status, { ...out, 'Content-Type': 'application/vnd.apple.mpegurl' });
      return res.end(rewritePlaylist(body, finalUrl, proto + '://' + req.headers.host));
    }
    res.writeHead(up.status, { ...out, 'Content-Type': type || 'text/plain' });
    return res.end(body);
  }

  ['content-type', 'content-length', 'content-range', 'accept-ranges'].forEach(h => { const v = up.headers.get(h); if (v) out[h] = v });
  if ((!out['content-type'] || /octet-stream|text\/plain/.test(out['content-type'])) && /\.ts(\?|$)/i.test(finalUrl)) out['content-type'] = 'video/mp2t';
  delete out['content-length'];               // streamed live data: let Node use chunked transfer
  res.writeHead(up.status, out);
  if (req.method === 'HEAD' || !up.body) return res.end();
  Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res);
}).listen(PORT, () => console.log('KP proxy listening on ' + PORT));
