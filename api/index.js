'use strict';

const MANIFEST = {
  id: 'org.saad.customstream.v1',
  version: '1.1.0',
  name: 'My Custom Cinema (1080p + Arabic)',
  description: 'محرك بث شخصي: جودة 1080p WEB-DL أصلية + ترجمة عربية بشرية متزامنة',
  resources: ['stream', 'subtitles'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: []
};

const DEFAULT_SUB_SOURCES = ['https://opensubtitles-v3.strem.io'];
const MAX_SUBTITLES = 6;

// كلمات تدل على أن الترجمة آلية ويجب استبعادها
const AI_KEYWORDS = [
  'machine', 'google translate', 'deepl', 'auto-translated',
  'ai translated', 'chatgpt', 'ترجمة آلية', 'ترجمة جوجل'
];

// فرق السحب الرسمية التي تحتوي غالباً على ترجمة عربية مدمجة من Netflix/AppleTV+
const OFFICIAL_GROUPS = ['flux', 'ntb', 'cmrg', 'tepes', 'mzabi', 'nf', 'amzn', 'atvp', 'dsnp'];

const RE = {
  webDl: /web[ ._-]?dl/i,
  webRip: /web[ ._-]?rip/i
};

/* ───────────────────────── Helpers ───────────────────────── */

const posNum = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

function normalizeBase(raw) {
  let s = String(raw || '').trim();
  if (!s) return null;
  s = s.replace(/^stremio:\/\//i, 'https://');
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  s = s.replace(/\/manifest\.json.*$/i, '').replace(/\/+$/, '');
  try {
    return new URL(s).href.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function sendJson(res, data, status = 200) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.statusCode = status;
  res.end(JSON.stringify(data));
}

async function safeFetch(url, timeoutMs = 5000) {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'application/json'
      }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchJSON(url, timeoutMs = 6500) {
  const json = await safeFetch(url, timeoutMs);
  return { ok: Boolean(json), json };
}

/* ───────────────────────── 1. Streams Engine ───────────────────────── */

async function getFilteredStreams(type, id) {
  const customDirect = String(process.env.SOURCE_ADDONS || '')
    .split(/[\s,]+/)
    .map(normalizeBase)
    .filter(Boolean);

  const directSources = customDirect.length ? customDirect : ['https://webstreamr.hayd.uk'];

  const [directResults, torrentData] = await Promise.all([
    Promise.all(directSources.map((base) => safeFetch(`${base}/stream/${type}/${encodeURIComponent(id)}.json`, 5000))),
    safeFetch(`https://torrentio.strem.fun/sort=seeders|qualityfilter=4k,720p,480p,scr,cam/stream/${type}/${encodeURIComponent(id)}.json`, 5500)
  ]);

  const finalStreams = [];

  // أولاً: إضافة روابط البث المباشر الفورية (HTTPS)
  for (const directData of directResults) {
    if (directData && Array.isArray(directData.streams)) {
      for (const s of directData.streams) {
        if (!s || s.infoHash || !s.url) continue;
        const fullText = `${s.name || ''} ${s.title || ''}`.toLowerCase();
        if (fullText.includes('1080') || !fullText.includes('720')) {
          finalStreams.push({
            ...s,
            name: '⚡ بث مباشر فوري\n1080p HTTP',
            title: `${s.title || 'Direct Stream'}\n✅ تشغيل فوري بدون انتظار`
          });
        }
      }
    }
  }

  // ثانياً: فلترة روابط 1080p WEB-DL الأصلية
  if (torrentData && Array.isArray(torrentData.streams)) {
    const filtered = torrentData.streams
      .filter((s) => {
        const text = `${s.name || ''} ${s.title || ''}`.toLowerCase();
        const is1080 = text.includes('1080p');
        const isBadQuality = /(cam|hdcam|ts|telesync|scr|screener|remux|2160p|4k)/i.test(text);
        return is1080 && !isBadQuality;
      })
      .map((s) => {
        const text = `${s.name || ''} ${s.title || ''}`.toLowerCase();
        const isWebDL = text.includes('web-dl') || text.includes('webrip');
        const hasOfficialGroup = OFFICIAL_GROUPS.some((g) => text.includes(g));
        const hasArabicFlag = text.includes('ara') || text.includes('arabic') || text.includes('multi');

        let score = 0;
        if (isWebDL) score += 10;
        if (hasOfficialGroup) score += 15;
        if (hasArabicFlag) score += 20;

        const badge = (hasOfficialGroup || hasArabicFlag)
          ? '💎 1080p WEB-DL [ترجمة أصلية مدمجة]'
          : '🎬 1080p WEB-DL';

        return {
          ...s,
          _score: score,
          name: badge,
          title: s.title
        };
      })
      .sort((a, b) => b._score - a._score)
      .slice(0, 5);

    finalStreams.push(...filtered);
  }

  return finalStreams;
}

/* ───────────────────────── 2. Subtitles Engine ───────────────────────── */

function getSubtitleSources() {
  const custom = String(process.env.SUBTITLE_ADDONS || '')
    .split(/[\s,]+/)
    .map(normalizeBase)
    .filter(Boolean);
  return [...new Set([...custom, ...DEFAULT_SUB_SOURCES])];
}

async function resolveSubtitles(type, id, extra) {
  const timeout = posNum(process.env.UPSTREAM_TIMEOUT_MS, 6500);
  const suffix = extra ? '/' + extra : '';
  const hasHashOrFile = /videoHash=|filename=/i.test(extra || '');
  const sources = getSubtitleSources();

  const [imdbId, season, episode] = id.split(':');
  let videoFilename = '';
  if (extra) {
    const params = new URLSearchParams(extra);
    videoFilename = (params.get('filename') || '').toLowerCase();
  }

  // جلب من إضافات Stremio (OpenSubtitles + SUBTITLE_ADDONS) ومن SubDL API إن وُجد المفتاح
  const addonPromises = sources.map((b) =>
    fetchJSON(`${b}/subtitles/${type}/${encodeURIComponent(id)}${suffix}.json`, timeout)
  );

  const subdlKey = process.env.SUBDL_API_KEY;
  let subdlPromise = Promise.resolve(null);
  if (subdlKey) {
    let subdlUrl = `https://api.subdl.com/api/v1/subtitles?api_key=${subdlKey}&imdb_id=${imdbId}&languages=AR`;
    if (type === 'series' && season && episode) {
      subdlUrl += `&season_number=${season}&episode_number=${episode}`;
    }
    subdlPromise = safeFetch(subdlUrl, timeout);
  }

  const [settled, subdlData] = await Promise.all([
    Promise.allSettled(addonPromises),
    subdlPromise
  ]);

  const found = [];

  // 1. معالجة نتائج إضافات Stremio مع الحفاظ على ترتيب البصمة الدقيقة
  settled.forEach((res, srcIndex) => {
    const v = res.status === 'fulfilled' ? res.value : { json: null };
    const list = v.json && Array.isArray(v.json.subtitles) ? v.json.subtitles : [];
    list.forEach((sub, order) => {
      if (!sub || typeof sub !== 'object') return;
      const lang = String(sub.lang || '').toLowerCase();
      if (lang !== 'ara' && lang !== 'ar') return;
      if (typeof sub.url !== 'string' || !/^https?:\/\//i.test(sub.url)) return;

      const hay = Object.values(sub).filter((x) => typeof x === 'string').join(' ').toLowerCase();
      if (AI_KEYWORDS.some((kw) => hay.includes(kw))) return;

      const isWeb = RE.webDl.test(hay) || RE.webRip.test(hay);
      const groupMatch = videoFilename && OFFICIAL_GROUPS.some((g) => videoFilename.includes(g) && hay.includes(g));
      found.push({
        sub,
        srcIndex,
        order,
        isWeb,
        groupMatch,
        hashMatched: hasHashOrFile && order < 3
      });
    });
  });

  // 2. معالجة نتائج SubDL API (إن وُجد مفتاح SUBDL_API_KEY)
  if (subdlData && subdlData.status && Array.isArray(subdlData.subtitles)) {
    subdlData.subtitles.forEach((sub, order) => {
      const release = (sub.release_name || sub.name || '').toLowerCase();
      const comment = (sub.comment || '').toLowerCase();
      if (AI_KEYWORDS.some((kw) => release.includes(kw) || comment.includes(kw))) return;

      const isWeb = RE.webDl.test(release) || RE.webRip.test(release) || release.includes('netflix') || release.includes('apple');
      const groupMatch = videoFilename && OFFICIAL_GROUPS.some((g) => videoFilename.includes(g) && release.includes(g));

      found.push({
        sub: {
          id: `subdl-${sub.url}`,
          url: `https://dl.subdl.com${sub.url}`,
          lang: 'ara'
        },
        srcIndex: 99,
        order,
        isWeb,
        groupMatch,
        hashMatched: false
      });
    });
  }

  // الترتيب: المطابقة الدقيقة بالبصمة أولاً، ثم تطابق فريق السحب، ثم نسخ WEB-DL
  found.sort((a, b) => {
    if (hasHashOrFile) {
      return Number(b.hashMatched) - Number(a.hashMatched) ||
             Number(b.groupMatch) - Number(a.groupMatch) ||
             a.srcIndex - b.srcIndex ||
             a.order - b.order;
    }
    return Number(b.groupMatch) - Number(a.groupMatch) ||
           Number(b.isWeb) - Number(a.isWeb) ||
           a.srcIndex - b.srcIndex ||
           a.order - b.order;
  });

  const seen = new Set();
  const subtitles = [];
  for (const f of found) {
    if (seen.has(f.sub.url)) continue;
    seen.add(f.sub.url);
    const tag = f.hashMatched ? '⚡ Exact Sync' : f.groupMatch ? '💎 Group Match' : f.isWeb ? 'WEB-DL' : 'Arabic';
    subtitles.push({
      ...f.sub,
      id: `${tag} #${subtitles.length + 1} (${f.sub.id || 'sub'})`,
      lang: 'ara'
    });
    if (subtitles.length >= MAX_SUBTITLES) break;
  }
  return subtitles;
}

/* ───────────────────────── Router ───────────────────────── */

module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') return sendJson(res, {}, 204);

  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);

  if (urlPath === '/' || urlPath === '/manifest.json') {
    return sendJson(res, MANIFEST);
  }

  const streamMatch = urlPath.match(/^\/stream\/(movie|series)\/([^/]+)\.json$/);
  if (streamMatch) {
    const [, type, id] = streamMatch;
    const streams = await getFilteredStreams(type, id);
    return sendJson(res, { streams });
  }

  const subMatch = urlPath.match(/^\/subtitles\/(movie|series)\/([^/]+?)(?:\/([^/]+))?\.json$/);
  if (subMatch) {
    const [, type, id, extraStr] = subMatch;
    const subtitles = await resolveSubtitles(type, id, extraStr);
    return sendJson(res, { subtitles });
  }

  return sendJson(res, { error: 'Not Found' }, 404);
};
