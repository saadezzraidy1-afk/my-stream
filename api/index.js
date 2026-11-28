const JSZip = require("jszip");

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

const AI_KEYWORDS = [
  "machine", "google translate", "deepl", "auto-translated",
  "ai translated", "chatgpt", "ترجمة آلية", "ترجمة جوجل"
];

const OFFICIAL_GROUPS = ["flux", "ntb", "cmrg", "tepes", "mzabi", "nf", "amzn", "atvp", "dsnp", "web-dl", "webrip", "bluray"];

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

// 1. محرك جلب وفلترة البث (نفس النسخة الأولى التي تعمل لديك بنجاح)
async function getFilteredStreams(type, id) {
  const [directData, torrentData] = await Promise.all([
    safeFetch(`https://webstreamr.hayd.uk/stream/${type}/${id}.json`),
    safeFetch(`https://torrentio.strem.fun/sort=seeders|qualityfilter=4k,720p,480p,scr,cam/stream/${type}/${id}.json`)
  ]);

  const finalStreams = [];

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
        const hasOfficialGroup = OFFICIAL_GROUPS.slice(0, 9).some((g) => text.includes(g));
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
      .slice(0, 5);

    finalStreams.push(...filtered);
  }

  return finalStreams;
}

// 2. محرك الترجمة الذكي (يفك ضغط SubDL تلقائياً + يطابق بصمة الفيديو)
async function getOriginalArabicSubtitles(type, id, extraStr, hostUrl) {
  const subtitles = [];
  const [imdbId, season, episode] = id.split(":");
  const subdlKey = process.env.SUBDL_API_KEY;

  let videoFilename = "";
  let videoHash = "";
  if (extraStr) {
    const params = new URLSearchParams(extraStr);
    videoFilename = (params.get("filename") || "").toLowerCase();
    videoHash = params.get("videoHash") || "";
  }

  // أولاً: OpenSubtitles (عند وجود videoHash يعطي ترجمة متزامنة بالملي لنسخة التورنت)
  const osUrl = extraStr
    ? `https://opensubtitles-v3.strem.io/subtitles/${type}/${id}/${extraStr}.json`
    : `https://opensubtitles-v3.strem.io/subtitles/${type}/${id}.json`;

  const osData = await safeFetch(osUrl);
  if (osData && Array.isArray(osData.subtitles)) {
    const arSubs = osData.subtitles
      .filter((s) => s.lang === "ara" || s.lang === "ar")
      .slice(0, 5)
      .map((s, idx) => ({
        id: s.id || `os-ar-${idx}`,
        url: s.url,
        lang: "ara",
        // إذا كان هناك بصمة فيديو، فإن أول ترجمتين من OpenSubtitles تكونان مطابقتين للملف تماماً
        _score: videoHash && idx < 2 ? 50 - idx : 10 - idx
      }));
    subtitles.push(...arSubs);
  }

  // ثانياً: SubDL API مع تمرير الرابط عبر وسيط فك الضغط الخاص بسيرفرك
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

        if (AI_KEYWORDS.some((kw) => release.includes(kw) || comment.includes(kw))) continue;

        let matchScore = 15;
        // تطابق اسم فريق السحب بين الفيديو والترجمة
        if (videoFilename) {
          for (const group of OFFICIAL_GROUPS) {
            if (videoFilename.includes(group) && release.includes(group)) {
              matchScore += 35;
            }
          }
        } else if (release.includes("web-dl") || release.includes("netflix") || release.includes("amzn")) {
          // في حال البث المباشر، نعطي الأولوية لنسخ WEB-DL لأنها المصدر المعتمد للبث
          matchScore += 25;
        }

        const proxySrtUrl = `${hostUrl}/srt?path=${encodeURIComponent(sub.url)}&ep=${episode || ""}`;

        subtitles.push({
          id: `subdl-${sub.url}`,
          url: proxySrtUrl,
          lang: "ara",
          _score: matchScore
        });
      }
    }
  }

  return subtitles.sort((a, b) => b._score - a._score);
}

// 3. وسيط فوري لفك ضغط ملفات SubDL (.zip) وتحويلها إلى .srt نقي يقرأه Stremio
async function serveUnzippedSrt(res, zipPath, targetEpisode) {
  try {
    const zipRes = await fetch(`https://dl.subdl.com${zipPath}`, { signal: AbortSignal.timeout(6000) });
    if (!zipRes.ok) return res.status(404).send("Subtitle not found");

    const arrayBuffer = await zipRes.arrayBuffer();
    const zip = await JSZip.loadAsync(arrayBuffer);

    const srtFiles = Object.keys(zip.files).filter(
      (name) => !zip.files[name].dir && /\.(srt|vtt|ass)$/i.test(name)
    );

    if (srtFiles.length === 0) return res.status(404).send("No SRT in archive");

    // إذا كان الملف المضغوط يحتوي موسماً كاملاً، نختار ملف الحلقة المطلوبة
    let chosenFile = srtFiles[0];
    if (targetEpisode && srtFiles.length > 1) {
      const epPadded = String(targetEpisode).padStart(2, "0");
      const epRegex = new RegExp(`(e|ep|episode|\\.|x)${epPadded}(\\D|$)`, "i");
      const matched = srtFiles.find((f) => epRegex.test(f));
      if (matched) chosenFile = matched;
    }

    const srtContent = await zip.files[chosenFile].async("string");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.status(200).send(srtContent);
  } catch {
    return res.status(500).send("Error extracting subtitle");
  }
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") return sendJson(res, {});

  const fullUrl = new URL(req.url, `https://${req.headers.host}`);
  const urlPath = decodeURIComponent(fullUrl.pathname);
  const hostUrl = `https://${req.headers.host}`;

  if (urlPath === "/" || urlPath === "/manifest.json") {
    return sendJson(res, MANIFEST);
  }

  if (urlPath === "/srt") {
    const zipPath = fullUrl.searchParams.get("path");
    const ep = fullUrl.searchParams.get("ep");
    if (!zipPath) return res.status(400).send("Missing path");
    return serveUnzippedSrt(res, zipPath, ep);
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
    const subtitles = await getOriginalArabicSubtitles(type, id, extraStr, hostUrl);
    return sendJson(res, { subtitles });
  }

  res.status(404).json({ error: "Not Found" });
};
