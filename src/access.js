import net from 'node:net';
import { createHash, timingSafeEqual } from 'node:crypto';
import { cfg } from './config.js';

// Кто может обращаться к MCP и API подтверждений. Стенд слушает на 127.0.0.1, но туда же
// ходит браузер человека: без проверки Origin любая открытая в нём страница - чужой сайт или
// HTML, который написал агент, - могла бы послать запрос и разрешить доступ к серверу.

const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
const bare = (name) => name.replace(/^\[|\]$/g, '').toLowerCase();

/**
 * Имя, которое чужой сайт не может направить на наш адрес (DNS rebinding): IP, localhost, имя
 * без точек из сети Docker - и имена, которые человек сам назвал в .env.
 */
export function trustedHost(hostname) {
  const name = bare(hostname);
  if (!name) return false;
  if (net.isIP(name) || !name.includes('.') || name.endsWith('.localhost') || name === 'host.docker.internal') return true;
  return [cfg.traefikDomain, ...[cfg.publicBaseUrl, cfg.peerBaseUrl, ...cfg.allowedOrigins].map(hostOf)]
    .some((known) => known && bare(known) === name);
}

/**
 * Запрос без Origin - не из браузера (CLI, агент) - проходит. С Origin - только своя страница:
 * тот же хост и порт, что в Host, адрес из PUBLIC_BASE_URL, домен traefik или TK_ALLOWED_ORIGINS.
 */
export function originAllowed({ origin, host }) {
  if (origin === undefined) return true;
  if (cfg.allowedOrigins.includes(origin)) return true;

  let url;
  try { url = new URL(origin); } catch { return false; }
  if (!/^https?:$/.test(url.protocol)) return false;

  if (URL.canParse(cfg.publicBaseUrl) && new URL(cfg.publicBaseUrl).origin === url.origin) return true;
  if (cfg.traefikDomain && url.host === cfg.traefikDomain.toLowerCase()) return true;

  // Порт сравнивается вместе с хостом: просмотр /view и dev-серверы живут на том же 127.0.0.1.
  // Host разбирается по схеме Origin - так порт по умолчанию (:80, :443) отпадает у обоих.
  let own;
  try { own = new URL(`${url.protocol}//${host}`); } catch { return false; }
  return own.host === url.host && trustedHost(own.hostname);
}

const digest = (value) => createHash('sha256').update(value).digest();

/** Bearer-токен MCP. TK_MCP_TOKEN не задан - проверки нет. */
export function tokenAllowed({ authorization }) {
  if (!cfg.mcpToken) return true;
  const given = /^Bearer\s+(.+)$/i.exec(authorization || '')?.[1].trim();
  return Boolean(given) && timingSafeEqual(digest(given), digest(cfg.mcpToken));
}
