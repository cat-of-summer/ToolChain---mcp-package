import { cfg } from './config.js';
import { pick } from './i18n.js';

// Адреса стенда с разных сторон. Человек открывает 127.0.0.1, а соседний контейнер (layout с
// браузером) под этим адресом видит самого себя: ему нужен адрес из TK_PEER_BASE_URL.

const encode = (rel) => rel.split('/').map(encodeURIComponent).join('/');

/** Имя хоста, под которым стенд видит сосед. Не задано - имя сервиса из релизного compose. */
export const peerHost = () => (cfg.peerBaseUrl ? new URL(cfg.peerBaseUrl).hostname : 'toolkit');

/** Просмотр файла в браузере человека: порт опубликован только на 127.0.0.1. */
export const viewUrl = (rel) => `http://127.0.0.1:${cfg.viewPort}/view/${encode(rel)}`;

/** Поля ответа для соседа. TK_PEER_BASE_URL не задан - полей нет вовсе. */
export function peerFields(rel) {
  return cfg.peerBaseUrl ? { peerUrl: `http://${peerHost()}:${cfg.viewPort}/view/${encode(rel)}` } : {};
}

/** Как поднять dev-сервер, чтобы до него дошли браузер соседа и человек. */
export function devServerHint() {
  const at = (host) => `http://${host}:<порт>`;
  const en = (host) => `http://${host}:<port>`;
  const hosts = cfg.peerBaseUrl ? [peerHost()] : ['toolkit', 'host.docker.internal'];
  const allowed = JSON.stringify(hosts);
  return pick({
    ru: `слушать 0.0.0.0 (не localhost), порт из ${cfg.devPorts}; браузеру layout - ${cfg.peerBaseUrl
      ? at(hosts[0]) : `${at(hosts[0])} в общей сети Docker, ${at(hosts[1])} в разных`}; `
      + `человеку - ${at('127.0.0.1')}; Vite: --host 0.0.0.0 --strictPort и server.allowedHosts: ${allowed}`,
    en: `listen on 0.0.0.0 (not localhost), a port from ${cfg.devPorts}; for the layout browser - ${cfg.peerBaseUrl
      ? en(hosts[0]) : `${en(hosts[0])} on a shared Docker network, ${en(hosts[1])} otherwise`}; `
      + `for the human - ${en('127.0.0.1')}; Vite: --host 0.0.0.0 --strictPort and server.allowedHosts: ${allowed}`,
  });
}
