// Единственное место, где читается окружение. Всё остальное берёт значения отсюда:
// иначе умолчание «сколько ждать подтверждения» разъезжается по трём файлам.

const int = (name, def) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  return Number.isFinite(n) ? n : def;
};

const str = (name, def = '') => {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? def : raw;
};

/** Адрес http(s) без завершающего слеша. Опечатка не роняет стенд: значение отбрасывается. */
const webUrl = (name) => {
  const raw = str(name).trim().replace(/\/+$/, '');
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw) && URL.canParse(raw)) return raw;
  console.error(`[toolkit] ${name}=${raw} - не адрес http(s)://…, значение не используется`);
  return '';
};

/** Порт или диапазон "8940-8949" - в том виде, в каком его публикует compose. */
const ports = (name, def) => {
  const raw = str(name, def).trim();
  const match = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(raw);
  if (match && Number(match[1]) <= Number(match[2] ?? match[1])) return raw;
  console.error(`[toolkit] ${name}=${raw} - не порт и не диапазон, взято ${def}`);
  return def;
};

const UNITS = { s: 1, m: 60, h: 3600, d: 86400 };

/** Длительность в мс: «12h», «30d», «90m», «45s»; голое число — секунды. */
export function duration(raw, def) {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([smhd]?)\s*$/i.exec(String(raw ?? ''));
  if (!match) return duration(def);
  return Number(match[1]) * UNITS[(match[2] || 's').toLowerCase()] * 1000;
}

const dur = (name, def) => duration(process.env[name], def);

export const cfg = {
  lang: str('TK_LANG', 'ru'),
  port: int('MCP_PORT', 8933),
  publicBaseUrl: str('PUBLIC_BASE_URL', `http://127.0.0.1:${int('MCP_PORT', 8933)}`),

  // Просмотр рабочей области /view/… - на своём порту: другой origin, чем у /api/approvals.
  viewPort: int('TK_VIEW_PORT', 8934),
  // Порты dev-серверов агента, опубликованные compose на 127.0.0.1
  devPorts: ports('TK_DEV_PORTS', '8940-8949'),

  // Соседний стенд layout: адрес этого стенда для него и его адрес. Пусто - стенд работает один.
  peerBaseUrl: webUrl('TK_PEER_BASE_URL'),
  layoutUrl: webUrl('TK_LAYOUT_URL'),

  // Доступ к MCP и API подтверждений: токен Bearer (пусто - без него) и origin, которым можно
  // обращаться из браузера сверх собственных страниц стенда.
  mcpToken: str('TK_MCP_TOKEN').trim(),
  allowedOrigins: str('TK_ALLOWED_ORIGINS').split(',').map((v) => v.trim().replace(/\/+$/, '')).filter(Boolean),
  traefikDomain: str('TRAEFIK_DOMAIN').trim(),

  // Подтверждения доступа к user@host: host — чтение и запись, по разу за сессию;
  // write — только запись; off — не спрашивать.
  approval: str('TK_APPROVAL', 'host'),
  approveTimeoutMs: int('TK_APPROVE_TIMEOUT', 300) * 1000,

  // Резолвер ссылок secret://… — сервис секретов. Пока не задан, ссылки отклоняются.
  secretResolverUrl: str('TK_SECRET_RESOLVER_URL'),
  secretResolverToken: str('TK_SECRET_RESOLVER_TOKEN'),
  secretResolverTimeoutMs: int('TK_SECRET_RESOLVER_TIMEOUT', 10) * 1000,

  // Журнал
  logMaxBytes: int('TK_LOG_MAX_BYTES', 1024 * 1024 * 1024),
  logFileBytes: int('TK_LOG_FILE_BYTES', 64 * 1024 * 1024),
  logInlineBytes: int('TK_LOG_INLINE_BYTES', 256 * 1024),

  // Потолки ответов агенту
  maxTextBytes: int('TK_MAX_TEXT_BYTES', 128 * 1024),
  dbMaxRows: int('TK_DB_MAX_ROWS', 500),
  maxUploadBytes: int('TK_MAX_UPLOAD_BYTES', 256 * 1024 * 1024),
  // Потолок вывода одной команды в памяти: без него cat большого файла кладёт сервер
  maxOutputBytes: int('TK_MAX_OUTPUT_BYTES', 32 * 1024 * 1024),

  // Транспорт
  sshIdleMs: int('TK_SSH_IDLE_MS', 300_000),
  execTimeoutMs: int('TK_EXEC_TIMEOUT', 120_000),
  // Сколько файлов files_get и files_put передают разом при работе с каталогом. Для FTP это
  // число соединений: лишние, которые сервер не пустил, отбрасываются.
  filesParallel: Math.max(1, int('TK_FILES_PARALLEL', 8)),

  // Рабочая среда. Сколько вызов ждёт команду, прежде чем отдать её в фон задачей:
  // клиенты MCP обрывают долгие вызовы, а сборка php длится минуты.
  foregroundMs: int('TK_FOREGROUND_TIMEOUT', 50) * 1000,
  // Сколько живут завершённые задачи и их логи
  jobsKeep: int('TK_JOBS_KEEP', 200),

  // Срок жизни поставленных инструментов — от последнего использования. Разовый живёт
  // TK_TOOL_TTL_ONCE; публичный и приватный — свою базу плюс TK_TOOL_TTL_PER_DAY за каждые
  // сутки, когда им пользовались, но не дольше TK_TOOL_TTL_MAX. Уборщик проходит раз в TK_TOOLS_SWEEP.
  toolTtl: {
    once: dur('TK_TOOL_TTL_ONCE', '12h'),
    public: dur('TK_TOOL_TTL_PUBLIC', '30d'),
    private: dur('TK_TOOL_TTL_PRIVATE', '30d'),
    perDay: dur('TK_TOOL_TTL_PER_DAY', '3d'),
    max: dur('TK_TOOL_TTL_MAX', '180d'),
  },
  toolsSweepMs: dur('TK_TOOLS_SWEEP', '1h'),

  // Папка проектов хоста, смонтированная в стенд (PROJECTS_DIR в .env): по этому префиксу
  // путь хоста, который знает агент (O:\Projects\shop), переводится в путь контейнера.
  // Относительный путь (./projects — умолчание релиза) префиксом не служит: агент таких
  // путей не знает, ему остаётся форма host:shop.
  projectsHost: /^([A-Za-z]:[\\/]|\/)/.test(str('PROJECTS_DIR')) ? str('PROJECTS_DIR') : '',

  // Проверка обновлений
  updateCheck: str('TK_UPDATE_CHECK', '1') !== '0',
  updateRepo: str('TK_UPDATE_REPO', 'cat-of-summer/ToolChain---mcp-package'),
  updateImage: str('TK_UPDATE_IMAGE', 'ghcr.io/cat-of-summer/toolchain---mcp-package'),
};

/**
 * Версия стенда — это тег образа, и источник у него ровно один: BUNDLE_IMAGE из .env, тот самый
 * ref, который правят руками при обновлении.
 */
export function imageTag(ref = process.env.BUNDLE_IMAGE) {
  const value = String(ref ?? '').trim();
  if (!value) return null;

  // Дайджест сильнее тега: ghcr.io/owner/app@sha256:… тега не несёт вовсе.
  const name = value.split('@')[0];
  const colon = name.lastIndexOf(':');
  if (colon < 0) return null;

  // Двоеточие в имени реестра — это порт (localhost:5000/app), а не тег: у тега слешей нет.
  const tag = name.slice(colon + 1);
  return tag && !tag.includes('/') ? tag : null;
}

cfg.version = imageTag() ?? 'unknown';

export default cfg;
