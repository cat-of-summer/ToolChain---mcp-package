import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { cfg } from './config.js';
import { trustedHost } from './access.js';
import * as ws from './workspace.js';

// Просмотр рабочей области в браузере: /view/<путь> с настоящим типом файла и без attachment,
// поэтому HTML открывается, а его относительные стили, скрипты и картинки подхватываются.
// Порт отдельный: другой порт - другой origin, и скрипт со страницы, которую написал агент,
// не дотягивается до /api/approvals.

const TEXT = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', map: 'application/json', webmanifest: 'application/manifest+json',
  xml: 'application/xml', xhtml: 'application/xhtml+xml', svg: 'image/svg+xml',
  txt: 'text/plain', log: 'text/plain', md: 'text/markdown', csv: 'text/csv', vtt: 'text/vtt',
};
const BINARY = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp', apng: 'image/apng',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4',
  pdf: 'application/pdf', wasm: 'application/wasm', zip: 'application/zip',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json',
};

/** Кодировка из <meta> страницы: заголовок сильнее meta, и чужую кодировку он бы сломал. */
function declaresCharset(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(1024);
    return /<meta[^>]+charset/i.test(head.toString('latin1', 0, fs.readSync(fd, head, 0, head.length, 0)));
  } finally {
    fs.closeSync(fd);
  }
}

export function mimeOf(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (TEXT[ext] === 'text/html' && declaresCharset(file)) return 'text/html';
  if (TEXT[ext]) return `${TEXT[ext]}; charset=utf-8`;
  return BINARY[ext] || 'application/octet-stream';
}

/** Один диапазон байтов: без него WebKit не играет видео, а перемотка не работает нигде. */
function rangeOf(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start > end ? { bad: true } : { start, end };
}

function fail(res, code, message, headers = {}) {
  res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(`${message}\n`);
}

function handle(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'только просмотр: GET и HEAD', { allow: 'GET, HEAD' });

  let url;
  let own;
  try {
    own = new URL(`http://${req.headers.host}`);
    url = new URL(req.url, own);
  } catch {
    return fail(res, 400, 'неверный адрес');
  }
  if (!trustedHost(own.hostname)) {
    return fail(res, 403, `имя ${own.hostname} стенду не знакомо: назовите его в TK_PEER_BASE_URL или TK_ALLOWED_ORIGINS`);
  }
  if (!url.pathname.startsWith('/view/')) {
    return fail(res, 404, 'здесь только /view/<путь в рабочей области>; пути ресурсов от корня (/css/…) '
      + 'требуют своего dev-сервера');
  }

  let file;
  try {
    const rel = decodeURIComponent(url.pathname.slice('/view/'.length));
    if (rel.includes('\0')) throw new URIError('нулевой байт');
    file = ws.resolve(rel);
  } catch (err) {
    return err instanceof URIError ? fail(res, 400, 'неверный адрес') : fail(res, 403, err.message);
  }

  let st = fs.statSync(file, { throwIfNoEntry: false });
  if (st?.isDirectory()) {
    // Без завершающего слеша относительные ссылки страницы ушли бы каталогом выше.
    if (!url.pathname.endsWith('/')) {
      res.writeHead(302, { location: `${url.pathname}/${url.search}`, 'cache-control': 'no-store' });
      return res.end();
    }
    try { file = ws.resolve(`${ws.describe(file).path}/index.html`); } catch (err) { return fail(res, 403, err.message); }
    st = fs.statSync(file, { throwIfNoEntry: false });
  }
  // Файл со слешем на конце: относительные ссылки такой страницы считались бы от неё как от каталога.
  else if (url.pathname.endsWith('/')) st = undefined;
  if (!st?.isFile()) return fail(res, 404, 'файл не найден');

  const headers = {
    'content-type': mimeOf(file),
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'accept-ranges': 'bytes',
  };
  const range = rangeOf(req.headers.range, st.size);
  if (range?.bad) return fail(res, 416, 'диапазон вне файла', { 'content-range': `bytes */${st.size}` });
  if (range) headers['content-range'] = `bytes ${range.start}-${range.end}/${st.size}`;
  headers['content-length'] = range ? range.end - range.start + 1 : st.size;

  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') return res.end();
  // Обрыв со стороны браузера - обычное дело; pipeline закрывает файл и не роняет процесс.
  return pipeline(fs.createReadStream(file, range ?? {}), res, () => {});
}

export function startView() {
  const server = http.createServer((req, res) => {
    try {
      handle(req, res);
    } catch (err) {
      if (!res.headersSent) fail(res, 500, err.message);
      else res.destroy();
    }
  });
  // Занятый порт просмотра не повод оставить агента без MCP.
  server.on('error', (err) => console.error(`[toolkit] просмотр /view на порту ${cfg.viewPort} не поднялся: ${err.message}`));
  server.listen(cfg.viewPort, '0.0.0.0', () => {
    console.log(`[toolkit] просмотр рабочей области на 0.0.0.0:${server.address().port}/view/`);
  });
  return server;
}
