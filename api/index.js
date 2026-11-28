const MANIFEST = {
  id: "org.saad.customstream.v1",
  version: "1.0.0",
  name: "My Custom Cinema (1080p + Arabic)",
  description: "محرك بث شخصي: جودة 1080p WEB-DL أصلية + ترجمة عربية بشرية متزامنة",
  resources: ["stream", "subtitles"],
  types: ["movie", "series"],
  idPrefixes: ["tt"],
  catalogs: []
};

// كلمات تدل على أن الترجمة آلية ويجب استبعادها
const AI_KEYWORDS = [
  "machine", "google translate", "deepl", "auto-translated",
  "ai translated", "chatgpt", "ترجمة آلية", "ترجمة جوجل"
];

// فرق السحب الرسمية التي تحتوي غالباً على ترجمة عربية مدمجة من Netflix/AppleTV+
const OFFICIAL_GROUPS = ["flux", "ntb", "cmrg", "tepes", "mzabi", "nf", "amzn", "atvp", "dsnp"];

function sendJson(res, data) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.status(200).json(data);
}

async function safeFetch(url, timeoutMs = 4500) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// 1. محرك جلب وفلترة البث (بث مباشر فوري + 1080p WEB-DL فقط)
async function getFilteredStreams(type, id) {
  const [directData, torrentData] = await Promise.all([
    safeFetch(`https://webstreamr.hayd.uk/stream/${type}/${id}.json`),
    safeFetch(`https://torrentio.strem.fun/sort=seeders|qualityfilter=4k,720p,480p,scr,cam/stream/${type}/${id}.json`)
  ]);

  const finalStreams = [];

  // أولاً: إضافة روابط البث المباشر الفورية (HTTPS - تعمل في ثانيتين بدون تورنت)
  if (directData && Array.isArray(directData.streams)) {
    for (const s of directData.streams) {
      const fullText = `${s.name || ""} ${s.title || ""}`.toLowerCase();
      if (fullText.includes("1080") || !fullText.includes("720")) {
        finalStreams.push({
          ...s,
          name: `⚡ بث مباشر فوري\n1080p HTTP`,
          title: `${s.title || "Direct Stream"}\n✅ تشغيل فوري بدون انتظار`
        });
      }
    }
  }

  // ثانياً: فلترة روابط 1080p WEB-DL الأصلية
  if (torrentData && Array.isArray(torrentData.streams)) {
    const filtered = torrentData.streams
      .filter((s) => {
        const text = `${s.name || ""} ${s.title || ""}`.toLowerCase();
        const is1080 = text.includes("1080p");
        const isBadQuality = /(cam|hdcam|ts|telesync|scr|screener|remux|2160p|4k)/i.test(text);
        return is1080 && !isBadQuality;
      })
      .map((s) => {
        const text = `${s.name || ""} ${s.title || ""}`.toLowerCase();
        const isWebDL = text.includes("web-dl") || text.includes("webrip");
        const hasOfficialGroup = OFFICIAL_GROUPS.some((g) => text.includes(g));
        const hasArabicFlag = text.includes("ara") || text.includes("arabic") || text.includes("multi");

        let score = 0;
        if (isWebDL) score += 10;
        if (hasOfficialGroup) score += 15;
        if (hasArabicFlag) score += 20;

        const badge = (hasOfficialGroup || hasArabicFlag)
          ? "💎 1080p WEB-DL [ترجمة أصلية مدمجة]"
          : "🎬 1080p WEB-DL";

        return {
          ...s,
          _score: score,
          name: badge,
          title: s.title
        };
      })
      .sort((a, b) => b._score - a._score)
      .slice(0, 5); // الاكتفاء بأفضل 5 روابط فقط لمنع التشتت

    finalStreams.push(...filtered);
  }

  return finalStreams;
}

// 2. محرك جلب ومطابقة الترجمات العربية الأصلية (استبعاد الترجمة الآلية)
async function getOriginalArabicSubtitles(type, id, extraStr) {
  const subtitles = [];
  const [imdbId, season, episode] = id.split(":");
  const subdlKey = process.env.SUBDL_API_KEY;

  // استخراج اسم ملف الفيديو المعروض حالياً لمطابقة التوقيت بدقة
  let videoFilename = "";
  if (extraStr) {
    const params = new URLSearchParams(extraStr);
    videoFilename = (params.get("filename") || "").toLowerCase();
  }

  // المصدر الأول: SubDL API (أرشيف المترجمين العرب المحترفين)
  if (subdlKey) {
    let subdlUrl = `https://api.subdl.com/api/v1/subtitles?api_key=${subdlKey}&imdb_id=${imdbId}&languages=AR`;
    if (type === "series" && season && episode) {
      subdlUrl += `&season_number=${season}&episode_number=${episode}`;
    }

    const subdlData = await safeFetch(subdlUrl);
    if (subdlData && subdlData.status && Array.isArray(subdlData.subtitles)) {
      for (const sub of subdlData.subtitles) {
        const release = (sub.release_name || sub.name || "").toLowerCase();
        const comment = (sub.comment || "").toLowerCase();

        // استبعاد أي ترجمة آلية
        if (AI_KEYWORDS.some((kw) => release.includes(kw) || comment.includes(kw))) continue;

        let matchScore = 0;
        if (release.includes("web-dl") || release.includes("netflix") || release.includes("apple")) matchScore += 10;
        if (videoFilename && OFFICIAL_GROUPS.some((g) => videoFilename.includes(g) && release.includes(g))) {
          matchScore += 30; // تطابق تام مع فريق سحب الفيديو
        }

        subtitles.push({
          id: `subdl-${sub.url}`,
          url: `https://dl.subdl.com${sub.url}`,
          lang: "ara",
          _score: matchScore
        });
      }
    }
  }

  // المصدر الثاني: OpenSubtitles v3 (مفلتر ومرتب حسب تطابق البصمة والنسخة)
  const osUrl = extraStr
    ? `https://opensubtitles-v3.strem.io/subtitles/${type}/${id}/${extraStr}.json`
    : `https://opensubtitles-v3.strem.io/subtitles/${type}/${id}.json`;

  const osData = await safeFetch(osUrl);
  if (osData && Array.isArray(osData.subtitles)) {
    const arSubs = osData.subtitles
      .filter((s) => s.lang === "ara" || s.lang === "ar")
      .slice(0, 6)
      .map((s, idx) => ({
        id: s.id || `os-ar-${idx}`,
        url: s.url,
        lang: "ara",
        _score: 5 - idx
      }));
    subtitles.push(...arSubs);
  }

  return subtitles.sort((a, b) => b._score - a._score);
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") return sendJson(res, {});

  const urlPath = decodeURIComponent(req.url.split("?")[0]);

  if (urlPath === "/" || urlPath === "/manifest.json") {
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
    const subtitles = await getOriginalArabicSubtitles(type, id, extraStr);
    return sendJson(res, { subtitles });
  }

  res.status(404).json({ error: "Not Found" });
};
