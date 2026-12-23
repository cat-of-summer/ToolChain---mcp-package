import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Связка со стендом layout: просмотр /view на своём порту, адреса для соседа, проверка Origin
// и токен MCP. Серверы настоящие, на случайных портах; настройки меняются прямо в cfg.

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tk-peer-'));
process.env.TK_ROOT = root;
process.env.TK_UPDATE_CHECK = '0';
process.env.MCP_PORT = '0';
process.env.TK_VIEW_PORT = '0';
process.env.TK_FOREGROUND_TIMEOUT = '2';
for (const name of ['TK_PEER_BASE_URL', 'TK_LAYOUT_URL', 'TK_MCP_TOKEN', 'TK_ALLOWED_ORIGINS', 'TK_DEV_PORTS',
  'TRAEFIK_DOMAIN', 'PUBLIC_BASE_URL']) delete process.env[name];

const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { cfg } = await import('../src/config.js');
const { start } = await import('../src/http.js');
const { startView } = await import('../src/view.js');
const { trustedHost } = await import('../src/access.js');
const queue = await import('../src/approve/queue.js');
const jobs = await import('../src/local/jobs.js');
const ws = await import('../src/workspace.js');

const base = fs.realpathSync(ws.ensure());
const api = start();
const view = startView();
await Promise.all([api, view].map((s) => (s.listening ? null : new Promise((ok) => s.once('listening', ok)))));
const apiPort = api.address().port;
const viewPort = view.address().port;
const defaults = { ...cfg, viewPort };
Object.assign(cfg, defaults);

test.afterEach(() => Object.assign(cfg, defaults));
test.after(() => {
  jobs.killAll();
  for (const server of [api, view]) { server.close(); server.closeAllConnections(); }
});

/** Сырой запрос: fetch не даёт задать Host и Origin и сам нормализует путь. */
function request(port, target, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: target, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const seen = (target, options) => request(viewPort, target, options);

const put = (rel, content) => {
  const file = path.join(base, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
put('site/index.html', '<!doctype html><link rel="stylesheet" href="css/a.css"><p>привет</p>');
put('site/css/a.css', 'p{color:red}');
put('site/old.html', '<meta http-equiv="Content-Type" content="text/html; charset=windows-1251">');
put('site/фото 1.png', 'png');
put('site/raw.неизвестное', 'x');
put('site/empty.txt', '');
put('site/clip.mp4', '0123456789');

async function connect(headers = {}) {
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${apiPort}/mcp`), { requestInit: { headers } }));
  return {
    client,
    call: async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text),
  };
}

const INIT = {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '0' } },
  }),
};
const init = (headers) => request(apiPort, '/mcp', { ...INIT, headers: { ...INIT.headers, ...headers } });

test('/view отдаёт страницу и её ресурсы с настоящим типом и без attachment', async () => {
  const page = await seen('/view/site/index.html');
  assert.equal(page.status, 200);
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(page.headers['content-disposition'], undefined);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.match(page.text, /привет/);

  assert.equal((await seen('/view/site/css/a.css')).headers['content-type'], 'text/css; charset=utf-8');
  assert.equal((await seen(`/view/site/${encodeURIComponent('фото 1.png')}`)).headers['content-type'], 'image/png');
  assert.equal((await seen(`/view/site/${encodeURIComponent('raw.неизвестное')}`)).headers['content-type'], 'application/octet-stream');
  assert.equal((await seen('/view/site/old.html')).headers['content-type'], 'text/html', 'кодировку из meta заголовок не перебивает');
  assert.equal((await seen('/view/site/empty.txt')).status, 200);
});

test('каталог отдаёт index.html, но только со слешем на конце', async () => {
  const bare = await seen('/view/site?v=1');
  assert.equal(bare.status, 302);
  assert.equal(bare.headers.location, '/view/site/?v=1');
  assert.match((await seen('/view/site/')).text, /привет/);
  assert.equal((await seen('/view/site/css/')).status, 404, 'без index.html списка файлов нет');
  assert.equal((await seen('/view/site/index.html/')).status, 404);
});

test('выход из области, симлинк наружу и кривой адрес отклоняются', async () => {
  fs.writeFileSync(path.join(root, 'secret.txt'), 'секрет');
  assert.equal((await seen('/view/..%2fsecret.txt')).status, 403);
  assert.equal((await seen('/view/site/..%2f..%2fsecret.txt')).status, 403);
  assert.equal((await seen('/view/..%5csecret.txt')).status, 403);
  assert.equal((await seen('/view/../secret.txt')).status, 404);
  assert.equal((await seen('/view/%2e%2e/secret.txt')).status, 404);
  assert.equal((await seen('/view/%00')).status, 400);
  assert.equal((await seen('/view/%zz')).status, 400);
  assert.equal((await seen(`/view/${encodeURIComponent('нет')}`)).status, 404);

  if (process.platform === 'win32') return;
  fs.symlinkSync(root, path.join(base, 'out'));
  fs.mkdirSync(path.join(base, 'trap'));
  fs.symlinkSync(path.join(root, 'secret.txt'), path.join(base, 'trap', 'index.html'));
  assert.equal((await seen('/view/out/secret.txt')).status, 403);
  assert.equal((await seen('/view/trap/')).status, 403, 'и когда наружу ведёт index.html каталога');
});

test('диапазон байтов, HEAD и чужие методы', async () => {
  const part = await seen('/view/site/clip.mp4', { headers: { range: 'bytes=2-4' } });
  assert.equal(part.status, 206);
  assert.equal(part.text, '234');
  assert.equal(part.headers['content-range'], 'bytes 2-4/10');
  assert.equal((await seen('/view/site/clip.mp4', { headers: { range: 'bytes=-3' } })).text, '789');
  assert.equal((await seen('/view/site/clip.mp4', { headers: { range: 'bytes=7-' } })).text, '789');
  assert.equal((await seen('/view/site/clip.mp4', { headers: { range: 'bytes=20-30' } })).status, 416);

  const head = await seen('/view/site/clip.mp4', { method: 'HEAD' });
  assert.equal(head.headers['content-length'], '10');
  assert.equal(head.text, '');
  assert.equal((await seen('/view/site/clip.mp4', { method: 'POST' })).status, 405);
});

test('на порту просмотра нет API, на порту API нет просмотра', async () => {
  assert.equal((await seen('/api/approvals')).status, 404);
  assert.equal((await seen('/mcp', { method: 'POST' })).status, 405);
  assert.equal((await request(apiPort, '/view/site/index.html')).status, 404);
});

test('просмотр не открывается под чужим именем - защита от DNS rebinding', async () => {
  const as = async (host) => (await seen('/view/site/index.html', { headers: { host } })).status;
  assert.equal(await as(`evil.example:${viewPort}`), 403);
  for (const host of ['toolkit:8934', 'node_toolkit:8934', 'host.docker.internal:8934', '192.168.1.5:8934', '[::1]:8934', 'localhost']) {
    assert.equal(await as(host), 200, host);
  }
  cfg.peerBaseUrl = 'http://toolkit.vpn.example:8092';
  assert.equal(await as('toolkit.vpn.example:8934'), 200, 'имя из TK_PEER_BASE_URL - своё');
  assert.equal(trustedHost(''), false);
});

test('без настроек соседа ответы прежние: peerUrl и layout отсутствуют', async () => {
  const { client, call } = await connect();
  const link = await call('ws_link', { path: 'site/index.html' });
  assert.equal('peerUrl' in link, false);
  assert.match(link.url, /\/files\/site\/index\.html$/);
  assert.equal(link.viewUrl, `http://127.0.0.1:${viewPort}/view/site/index.html`);

  const info = await call('toolkit_info');
  assert.equal('peerUrl' in info.обмен, false);
  assert.equal('layout' in info, false);
  assert.match(info.devСервер, /0\.0\.0\.0.*8940-8949.*http:\/\/toolkit:<порт>.*http:\/\/host\.docker\.internal:<порт>.*allowedHosts/);

  const form = new FormData();
  form.append('file', new Blob(['x']), 'a.txt');
  const up = await (await fetch(`http://127.0.0.1:${apiPort}/upload`, { method: 'POST', body: form })).json();
  assert.equal('peerUrl' in up.uploaded[0], false);
  await client.close();
});

test('TK_PEER_BASE_URL даёт peerUrl на порт просмотра, TK_LAYOUT_URL виден в toolkit_info', async () => {
  cfg.peerBaseUrl = 'http://toolkit:8933';
  cfg.layoutUrl = 'http://layout';
  const { client, call } = await connect();
  const link = await call('ws_link', { path: 'site/фото 1.png' });
  assert.equal(link.peerUrl, `http://toolkit:${viewPort}/view/site/${encodeURIComponent('фото 1.png')}`);
  assert.equal((await seen(new URL(link.peerUrl).pathname)).status, 200, 'по адресу для соседа файл отдаётся');

  const form = new FormData();
  form.append('file', new Blob(['x']), 'a.txt');
  const up = await (await fetch(`http://127.0.0.1:${apiPort}/upload?dir=in`, { method: 'POST', body: form })).json();
  assert.equal(up.uploaded[0].peerUrl, `http://toolkit:${viewPort}/view/in/a.txt`);

  const info = await call('toolkit_info');
  assert.equal(info.обмен.peerUrl, `http://toolkit:${viewPort}/view/<путь в рабочей области>`);
  assert.equal(info.layout, 'http://layout');
  assert.doesNotMatch(info.devСервер, /host\.docker\.internal/, 'адрес известен - второй вариант не нужен');
  await client.close();
});

test('подсказка о dev-сервере - только в ответе на background', async () => {
  const { client, call } = await connect();
  const dev = await call('exec', { command: 'sleep 30', background: true });
  assert.match(dev.devServer, /0\.0\.0\.0.*8940-8949/);
  const long = await call('exec', { command: 'sleep 30' });
  assert.ok(long.job);
  assert.equal('devServer' in long, false);
  await client.close();
});

test('MCP: без Origin и со своего адреса - можно, с чужого - 403', async () => {
  assert.equal((await init()).status, 200);
  assert.equal((await init({ origin: `http://127.0.0.1:${apiPort}` })).status, 200);
  assert.equal((await init({ origin: 'https://evil.example' })).status, 403);
  assert.equal((await init({ origin: `http://127.0.0.1:${viewPort}` })).status, 403, 'страница агента с порта просмотра');
  assert.equal((await init({ origin: 'null' })).status, 403, 'фрейм в песочнице');
  assert.equal((await init({ origin: `http://evil.example:${apiPort}`, host: `evil.example:${apiPort}` })).status, 403, 'DNS rebinding');
  cfg.allowedOrigins = ['http://localhost:6274'];
  assert.equal((await init({ origin: 'http://localhost:6274' })).status, 200, 'TK_ALLOWED_ORIGINS');
});

test('загрузка: curl и своя страница пишут файл, чужая - нет', async () => {
  const upload = async (name, extra) => {
    const body = `--b\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n\r\nтекст\r\n--b--\r\n`;
    const res = await request(apiPort, '/upload?dir=origin', {
      method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=b', ...extra }, body,
    });
    return { status: res.status, saved: fs.existsSync(path.join(base, 'origin', name)) };
  };
  const yes = { status: 200, saved: true };
  const no = { status: 403, saved: false };

  assert.deepEqual(await upload('curl.txt', {}), yes, 'curl и агент ходят без Origin');
  assert.deepEqual(await upload('own.txt', { origin: 'http://127.0.0.1:8092', host: '127.0.0.1:8092' }), yes);
  assert.deepEqual(await upload('evil.txt', { origin: 'https://evil.example' }), no);
  assert.deepEqual(await upload('view.txt', { origin: 'http://127.0.0.1:8934', host: '127.0.0.1:8092' }), no, 'страница из /view');
  assert.deepEqual(await upload('null.txt', { origin: 'null' }), no, 'фрейм в песочнице');
});

test('подтверждения: своя страница решает и напрямую, и за прокси, чужая - нет', async () => {
  const headers = { 'content-type': 'application/json' };
  const decide = async (extra) => {
    const id = queue.create({ tool: 'ssh_exec', target: 'u@h', summary: 'проверка' });
    const res = await request(apiPort, `/api/approvals/${id}`, {
      method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify({ decision: 'approved' }),
    });
    return { status: res.status, decided: queue.get(id).status === 'approved' };
  };
  const yes = { status: 200, decided: true };
  const no = { status: 403, decided: false };

  assert.deepEqual(await decide({}), yes, 'tk approve ходит без Origin');
  assert.deepEqual(await decide({ origin: 'http://127.0.0.1:8092', host: '127.0.0.1:8092' }), yes, 'через nginx: Host с портом');
  assert.deepEqual(await decide({ origin: 'http://toolkit', host: 'toolkit' }), yes);
  assert.deepEqual(await decide({ origin: 'http://127.0.0.1:8934', host: '127.0.0.1:8092' }), no, 'страница из /view');
  assert.deepEqual(await decide({ origin: 'http://127.0.0.1:8940', host: '127.0.0.1:8092' }), no, 'dev-сервер агента');
  assert.deepEqual(await decide({ origin: 'https://evil.example', host: '127.0.0.1:8092' }), no);

  assert.deepEqual(await decide({ origin: 'https://stand.example', host: 'stand.example' }), no, 'незнакомый домен');
  cfg.traefikDomain = 'stand.example';
  assert.deepEqual(await decide({ origin: 'https://stand.example', host: 'stand.example' }), yes, 'TRAEFIK_DOMAIN');
  cfg.traefikDomain = '';
  cfg.publicBaseUrl = 'https://stand.example/';
  assert.deepEqual(await decide({ origin: 'https://stand.example', host: 'node:8933' }), yes, 'PUBLIC_BASE_URL');

  assert.equal((await request(apiPort, '/api/approvals')).status, 200);
  assert.equal((await request(apiPort, '/api/approvals', { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await request(apiPort, '/api/approvals/stream', { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.match((await request(apiPort, '/approvals')).headers['content-security-policy'], /frame-ancestors 'self'/);
});

test('TK_MCP_TOKEN закрывает MCP, остальное работает как раньше', async () => {
  cfg.mcpToken = 'plain-token';
  const refused = await init();
  assert.equal(refused.status, 401);
  assert.equal(refused.headers['www-authenticate'], 'Bearer');
  assert.equal((await init({ authorization: 'Bearer other' })).status, 401);
  assert.equal((await init({ authorization: 'Basic dTpw' })).status, 401);
  assert.equal((await request(apiPort, '/health')).status, 200);
  assert.equal((await request(apiPort, '/api/approvals')).status, 200);

  assert.equal((await init({ authorization: 'Bearer plain-token' })).status, 200);
  const { client, call } = await connect({ authorization: 'Bearer plain-token' });
  const info = JSON.stringify(await call('toolkit_info'));
  assert.match(info, /по токену TK_MCP_TOKEN/);
  assert.equal(info.includes('plain-token'), false, 'сам токен агенту не показывается');
  await client.close();
});

test('опечатка в настройках не роняет стенд', async () => {
  process.env.TK_PEER_BASE_URL = 'toolkit';
  process.env.TK_LAYOUT_URL = 'http://layout/';
  process.env.TK_DEV_PORTS = '9000-8000';
  const fresh = (await import('../src/config.js?again')).cfg;
  assert.equal(fresh.peerBaseUrl, '');
  assert.equal(fresh.layoutUrl, 'http://layout');
  assert.equal(fresh.devPorts, '8940-8949');
});
