// Servidor local. O plugin do Figma conversa com ele em http://localhost:8787
const http = require('http');
const { capture } = require('./capture');

const PORT = process.env.PORT || 8787;

// O iframe do plugin tem origem "null", então o CORS precisa ser aberto.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

const send = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...CORS });
  res.end(JSON.stringify(body));
};

let busy = false;

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    return res.end();
  }

  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === '/health') {
    return send(res, 200, { ok: true, busy });
  }

  if (url.pathname !== '/capture') {
    return send(res, 404, { error: 'rota desconhecida' });
  }

  const target = url.searchParams.get('url');
  if (!target) return send(res, 400, { error: 'faltou o parâmetro url' });

  let parsed;
  try {
    parsed = new URL(target);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
  } catch {
    return send(res, 400, { error: 'URL inválida' });
  }

  if (busy) return send(res, 429, { error: 'já tem uma captura rodando, espera terminar' });

  busy = true;
  const started = Date.now();
  console.log(`→ capturando ${parsed.href}`);

  try {
    const data = await capture(parsed.href, {
      width: parseInt(url.searchParams.get('width'), 10) || 1440,
    });
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`✓ pronto em ${secs}s — ${data.width}x${data.height}`);
    send(res, 200, data);
  } catch (err) {
    console.error(`✗ falhou: ${err.message}`);
    send(res, 500, { error: err.message });
  } finally {
    busy = false;
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`html→figma rodando em http://localhost:${PORT}`);
  console.log('deixe esta janela aberta enquanto usar o plugin');
});
