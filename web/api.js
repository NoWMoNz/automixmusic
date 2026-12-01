// Finding the audio server and talking to it.

export class ServerOffline extends Error {
  constructor(message = "server offline") {
    super(message);
    this.name = "ServerOffline";
  }
}

/** "#k=<key>&g=<gistId>" → {key, gist} or null. */
export function parseShareHash(hash) {
  const p = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  const key = p.get("k");
  const gist = p.get("g");
  return key && gist ? { key, gist } : null;
}

const timeout = (ms) => (typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);

/** Read the current tunnel URL from the gist and check the server answers. */
export async function discoverServer(gistId, fetchFn = fetch) {
  let url;
  try {
    const res = await fetchFn(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
      cache: "no-store", signal: timeout(8000),
    });
    if (!res.ok) throw new Error(`gist ${res.status}`);
    const gist = await res.json();
    url = JSON.parse(gist.files["server.json"].content).url;
    if (typeof url !== "string" || !/^https:\/\//.test(url)) throw new Error("bad url in gist");
  } catch (e) {
    throw new ServerOffline(`อ่านที่อยู่เซิร์ฟเวอร์ไม่ได้: ${e.message}`);
  }
  url = url.replace(/\/+$/, "");
  await checkHealth(url, fetchFn);
  return url;
}

export async function checkHealth(baseUrl, fetchFn = fetch) {
  try {
    const res = await fetchFn(`${baseUrl}/api/health`, { cache: "no-store", signal: timeout(5000) });
    if (!res.ok) throw new Error(`health ${res.status}`);
  } catch (e) {
    throw new ServerOffline(`เซิร์ฟเวอร์ไม่ตอบ: ${e.message}`);
  }
}

export function createApi(baseUrl, key, fetchFn = (...a) => fetch(...a)) {
  const k = encodeURIComponent(key);
  const infoCache = new Map();
  const blobCache = new Map();
  const djCache = new Map();
  async function getJson(path) {
    let res;
    try {
      res = await fetchFn(`${baseUrl}${path}${path.includes("?") ? "&" : "?"}key=${k}`);
    } catch (e) {
      throw new ServerOffline(e.message);
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      // A non-JSON 5xx comes from Cloudflare, not our server: the tunnel/server is gone.
      if (!body?.error && res.status >= 500) throw new ServerOffline(`http_${res.status}`);
      throw new Error(body?.error || `http_${res.status}`);
    }
    return body;
  }
  return {
    health() {
      return checkHealth(baseUrl, fetchFn);
    },
    async playlist(url) {
      return (await getJson(`/api/playlist?url=${encodeURIComponent(url)}`)).tracks;
    },
    trackUrl(id) {
      return `${baseUrl}/api/track/${id}?key=${k}`;
    },
    /**
     * A URL to play the track from memory: the whole file is downloaded once into a blob, so
     * seeking (prev, lock-screen scrub, mix start) is instant instead of a 0.25–1.3 s
     * round trip through the tunnel. Falls back to streaming if the download fails.
     */
    audioUrl(id) {
      if (!blobCache.has(id)) {
        const url = this.trackUrl(id);
        const p = fetchFn(url)
          .then((res) => { if (!res.ok) throw new Error(`http_${res.status}`); return res.blob(); })
          .then((blob) => URL.createObjectURL(blob))
          .catch(() => { blobCache.delete(id); return url; });
        blobCache.set(id, p);
      }
      return blobCache.get(id);
    },
    /** Beat grid / tempo / key for DJ mixing, or null (analysis is optional; failures retry later). */
    dj(id) {
      if (!djCache.has(id)) {
        const p = getJson(`/api/track/${id}/dj`).catch(() => { djCache.delete(id); return null; });
        djCache.set(id, p);
      }
      return djCache.get(id);
    },
    /** Free in-memory tracks except the given ids. */
    release(keepIds) {
      const keep = new Set(keepIds);
      for (const [id, p] of blobCache) {
        if (keep.has(id)) continue;
        blobCache.delete(id);
        p.then((u) => { if (u.startsWith("blob:")) URL.revokeObjectURL(u); });
      }
    },
    info(id) {
      // One request per track: the server downloads + analyses on first ask, so
      // duplicate asks would only queue behind it (failures are not cached).
      if (!infoCache.has(id)) {
        const p = getJson(`/api/track/${id}/info`);
        infoCache.set(id, p);
        p.catch(() => infoCache.delete(id));
      }
      return infoCache.get(id);
    },
  };
}
