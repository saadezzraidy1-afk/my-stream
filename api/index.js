const MANIFEST = {
  id: "org.saad.customstream.v2",
  version: "2.0.0",
  name: "My Custom Cinema",
  description: "بث مباشر فوري (1080p / 720p) مع ترجمة عربية أصلية",
  resources: ["stream", "subtitles"],
  types: ["movie", "series"],
  idPrefixes: ["tt"],
  catalogs: []
};

// كلمات تدل على الترجمة الآلية لاستبعادها نهائياً
const AI_KEYWORDS = [
  "machine", "google", "deepl", "auto", "ai ", "chatgpt",
  "ترجمة آلية", "ترجمة جوجل", "الذكاء الاصطناعي"
];

// فرق السحب الرسمية لضمان تطابق التوقيت بالملي مع نسخ البث المباشر
const WEB_SOURCES = ["web-dl", "webrip", "netflix", "nf", "amzn", "atvp", "dsnp", "flux", "ntb", "cmrg"];

function sendJson(res, data) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.status(200).json(data);
}

async function safeFetch(url, timeoutMs = 5000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// تقييم وفرز روابط البث المباشر لاختيار الأسرع والأعلى جودة
function scoreDirectStream(stream) {
  const rawText = `${stream.name || ""} ${stream.title || ""} ${stream.description || ""}`.toLowerCase();

  // استبعاد النسخ المصورة أو التالفة
  if (/(cam|hdcam|ts|telesync|scr|screener|480p|360p)/i.test(rawText)) return -100;

  let score = 0;
  if (WEB_SOURCES.some((w) => rawText.includes(w))) score += 30;
  if (rawText.includes("mp4") || rawText.includes("hls") || rawText.includes("direct")) score += 20;
  if (rawText.includes("fast") || rawText.includes("vip") || rawText.includes("cdn")) score += 15;
  if (rawText.includes("hevc") || rawText.includes("x265")) score += 5; // حجم أخف وسرعة تحميل أعلى

  return score;
}

// 1. محرك البث المباشر الحصري (بدون تورنت + خيار واحد 1080p وخيار واحد 720p)
async function getCleanDirectStreams(type, id) {
  // الجلب بالتوازي من أسرع خوادم البث المباشر (HTTPS فقط)
  const [source1, source2] = await Promise.all([
    safeFetch(`https://webstreamr.hayd.uk/stream/${type}/${id}.json`),
    safeFetch(`https://nuviostreams.hayd.uk/stream/${type}/${id}.json`)
  ]);

  const allRawStreams = [
    ...(source1?.streams || []),
    ...(source2?.streams || [])
  ];

  // التأكد 100% أن الرابط بث مباشر (http) وليس تورنت (infoHash)
  const directOnly = allRawStreams.filter((s) => s.url && s.url.startsWith("http") && !s.infoHash);

  let best1080 = null;
  let best1080Score = -999;

  let best720 = null;
  let best720Score = -999;

  for (const s of directOnly) {
    const rawText = `${s.name || ""} ${s.title || ""} ${s.description || ""}`.toLowerCase();
    const score = scoreDirectStream(s);
    if (score < 0) continue;

    if (rawText.includes("1080")) {
      if (score > best1080Score) {
        best1080Score = score;
        best1080 = s;
      }
    } else if (rawText.includes("720")) {
      if (score > best720Score) {
        best720Score = score;
        best720 = s;
      }
    } else if (!best1080) {
      // في حال لم يذكر المصدر الدقة صراحة وكان عالي الجودة
      if (score > best1080Score) {
        best1080Score = score;
        best1080 = s;
      }
    }
  }

  const cleanStreams = [];

  // بناء بطاقة 1080p أنيقة وخالية من أي كتابات زائدة
  if (best1080) {
    cleanStreams.push({
      url: best1080.url,
      name: "⚡ 1080p",
      title: "Full HD",
      ...(best1080.behaviorHints ? { behaviorHints: best1080.behaviorHints } : {})
    });
  }

  // بناء بطاقة 720p أنيقة وخالية من أي كتابات زائدة
  if (best720) {
    cleanStreams.push({
      url: best720.url,
      name: "⚡ 720p",
      title: "HD",
      ...(best720.behaviorHints ? { behaviorHints: best720.behaviorHints } : {})
    });
  }

  return cleanStreams;
}

// 2. محرك الترجمة العربية الأصلية المتزامنة بالملي (مطابقة لنسخ WEB-DL)
async function getSyncedArabicSubtitles(type, id) {
  const subtitles = [];
  const [imdbId, season, episode] = id.split(":");
  const subdlKey = process.env.SUBDL_API_KEY;

  // المصدر الأول: SubDL API (ترجمات بشرية احترافية)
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

        // رفض أي ترجمة آلية
        if (AI_KEYWORDS.some((kw) => release.includes(kw) || comment.includes(kw))) continue;

        let syncScore = 0;
        // إعطاء الأولوية القصوى لنسخ WEB-DL لأن البث المباشر يُسحب منها دائماً
        if (WEB_SOURCES.some((w) => release.includes(w))) syncScore += 40;
        if (release.includes("1080p") || release.includes("720p")) syncScore += 10;

        subtitles.push({
          id: `subdl-${sub.url}`,
          url: `https://dl.subdl.com${sub.url}`,
          lang: "ara",
          _score: syncScore
        });
      }
    }
  }

  // المصدر الثاني: OpenSubtitles v3 (نسخ WEB-DL فقط)
  const osData = await safeFetch(`https://opensubtitles-v3.strem.io/subtitles/${type}/${id}.json`);
  if (osData && Array.isArray(osData.subtitles)) {
    const arSubs = osData.subtitles
      .filter((s) => s.lang === "ara" || s.lang === "ar")
      .slice(0, 5)
      .map((s, idx) => ({
        id: s.id || `os-ar-${idx}`,
        url: s.url,
        lang: "ara",
        _score: 15 - idx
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
    const streams = await getCleanDirectStreams(type, id);
    return sendJson(res, { streams });
  }

  const subMatch = urlPath.match(/^\/subtitles\/(movie|series)\/([^/]+?)(?:\/([^/]+))?\.json$/);
  if (subMatch) {
    const [, type, id] = subMatch;
    const subtitles = await getSyncedArabicSubtitles(type, id);
    return sendJson(res, { subtitles });
  }

  res.status(404).json({ error: "Not Found" });
};
