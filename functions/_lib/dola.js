// ============================================================
// dola.js — Dola share link → watermark-free images/videos
// Runs on Cloudflare Pages Functions and Node.js 18+ (uses only
// standard Web APIs: fetch / crypto.subtle / atob / URL).
// ============================================================

export class ParseError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ParseError';
    this.code = code;
  }
}

const SHARE_API =
  'https://www.dola.com/im/message/share/get?version_code=20800&language=en&device_platform=web&aid=495671&pkg_type=release_version&pc_version=3.43.0&samantha_web=1&web_platform=browser';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';

// Fixed salt used by the qAAB AES-CBC media token (same scheme as doubao-nomark)
const QAAB_SALT = hexToBytes(
  '4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524' +
    'f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58'
);

// Only these hosts may be proxied by /api/download (SSRF guard)
const MEDIA_HOST_SUFFIXES = ['ibyteimg.com', 'dola.com', 'douyinvod.com', 'byteimg.com'];

// Overridable outbound fetch (used by the local dev harness to route via a proxy)
let upstreamFetch = (input, init) => fetch(input, init);
export function setFetcher(fn) {
  upstreamFetch = fn;
}

// ---------------- helpers ----------------

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToBinString(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

function isHttpUrl(value) {
  return /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(value);
}

// Tolerant base64 decode: tries the three replacement alphabets the app uses
function decodeBase64Loose(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return null;
  const variants = [
    text,
    text.replace(/\$/g, '_').replace(/@/g, '/').replace(/#/g, '.'),
    text.replace(/\$/g, '+').replace(/@/g, '/').replace(/#/g, '='),
  ];
  const seen = [];
  for (let raw of variants) {
    if (!raw || seen.includes(raw)) continue;
    seen.push(raw);
    raw = raw.replace(/-/g, '+').replace(/_/g, '/');
    raw += '='.repeat((4 - (raw.length % 4)) % 4);
    if (!/^[A-Za-z0-9+/=]+$/.test(raw)) continue;
    try {
      const bin = atob(raw);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    } catch (e) {
      /* try next variant */
    }
  }
  return null;
}

function urlFromBytes(bytes) {
  if (!bytes || !bytes.length) return '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    const ok = b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126);
    if (!ok) return '';
  }
  const s = bytesToBinString(bytes).replace(/^[\s\u0000]+|[\s\u0000]+$/g, '');
  const m = s.match(/https?:\/\/\S+/);
  return m ? m[0] : '';
}

function stripPkcs7(bytes) {
  if (!bytes.length) return bytes;
  const pad = bytes[bytes.length - 1];
  if (pad < 1 || pad > 16 || pad > bytes.length) return bytes;
  for (let i = bytes.length - pad; i < bytes.length; i++) if (bytes[i] !== pad) return bytes;
  return bytes.slice(0, bytes.length - pad);
}

async function aesCbcDecryptUrl(payload, key, iv) {
  if (!payload.length || payload.length % 16 !== 0) return '';
  let plain;
  try {
    const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'AES-CBC' }, false, ['decrypt']);
    const buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, payload);
    plain = new Uint8Array(buf);
  } catch (e) {
    return '';
  }
  return urlFromBytes(plain) || urlFromBytes(stripPkcs7(plain));
}

async function decodeQaabToken(token, keySeed) {
  const data = decodeBase64Loose(token);
  const seed = decodeBase64Loose(keySeed);
  if (!data || !seed || !seed.length) return '';

  const firstDigest = new Uint8Array(await crypto.subtle.digest('SHA-512', seed.slice(0, 32)));
  const concat = new Uint8Array(firstDigest.length + QAAB_SALT.length);
  concat.set(firstDigest, 0);
  concat.set(QAAB_SALT, firstDigest.length);
  const material = new Uint8Array(await crypto.subtle.digest('SHA-512', concat));
  const key = material.slice(0, 16);
  const iv = material.slice(16, 32);

  const attempts = [];
  const startsA8 = data.length >= 4 && data[0] === 0xa8 && data[1] === 0 && data[2] === 1 && data[3] === 0;
  if (startsA8) {
    attempts.push({ payload: data.slice(4), key, iv }, { payload: data.slice(4), key: iv, iv: key });
    if (data.length > 36) {
      attempts.push({ payload: data.slice(36), key, iv: data.slice(20, 36) }, { payload: data.slice(36), key, iv });
    }
  } else {
    attempts.push({ payload: data, key, iv });
  }

  for (const a of attempts) {
    const url = await aesCbcDecryptUrl(a.payload, a.key, a.iv);
    if (url) return url;
  }
  return '';
}

// Decode a media token: plain URL / base64-wrapped URL / qAAB AES token
export async function decodeMainUrl(token, keySeed) {
  const text = String(token == null ? '' : token).trim();
  if (!text) return '';
  if (isHttpUrl(text)) return text;
  const decoded = decodeBase64Loose(text);
  const plain = decoded ? urlFromBytes(decoded) : '';
  if (plain) return plain;
  if (text.startsWith('qAAB') && keySeed) return decodeQaabToken(text, keySeed);
  return '';
}

function toHttps(url) {
  return url.replace(/^http:\/\//i, 'https://');
}

// ---------------- link validation ----------------

export function extractShareId(input) {
  const raw = String(input || '').trim();
  let u;
  try {
    u = new URL(raw);
  } catch (e) {
    throw new ParseError('Invalid link. Please paste a full Dola share link (https://www.dola.com/thread/...)', 'bad_url');
  }
  const host = (u.hostname || '').toLowerCase();
  const okHost = host === 'dola.com' || host.endsWith('.dola.com');
  const m = u.pathname.match(/^\/thread\/([A-Za-z0-9_-]{6,80})\/?$/);
  if (!okHost || !m) {
    throw new ParseError('This is not a Dola share link. It must look like https://www.dola.com/thread/XXXXX', 'bad_url');
  }
  return m[1];
}

// ---------------- fetch the share payload ----------------

export async function fetchShareData(shareId) {
  let res;
  try {
    res = await upstreamFetch(SHARE_API, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': UA, referer: 'https://www.dola.com/' },
      body: JSON.stringify({ share_id: shareId }),
    });
  } catch (e) {
    throw new ParseError('Network error while contacting Dola. Please try again later.', 'network');
  }
  if (!res.ok) throw new ParseError('Dola responded with HTTP ' + res.status + '.', 'http_' + res.status);
  let json;
  try {
    json = await res.json();
  } catch (e) {
    throw new ParseError('Unexpected response from Dola.', 'bad_response');
  }
  if (json && json.code !== 0) {
    const msg = String(json.msg || json.message || '');
    if (json.code === 710022003 || /country|region/i.test(msg)) {
      throw new ParseError(
        'The Dola service is temporarily unavailable for this request. Please try again in a minute.',
        'geo_blocked'
      );
    }
    if (json.code === 710012003 || /not found|invalid|expired|不存在|失效|过期|删除/i.test(msg)) {
      throw new ParseError('Share link not found, deleted or expired. Please create a fresh share link in Dola.', 'share_invalid');
    }
    throw new ParseError('Dola returned an error: ' + (msg || json.code), 'dola_error');
  }
  return json;
}

// ---------------- extraction ----------------

function eachCreation(blockContent) {
  let content = blockContent;
  if (typeof content === 'string') {
    try {
      content = JSON.parse(content);
    } catch (e) {
      return [];
    }
  }
  if (!content || typeof content !== 'object') return [];
  const creations = [];
  const cb = content.creation_block;
  if (cb && Array.isArray(cb.creations)) creations.push(...cb.creations);
  const rich = content.rich_media_layout_block;
  if (rich && Array.isArray(rich.media)) {
    for (const item of rich.media) if (item && item.creation) creations.push(item.creation);
  }
  return creations.filter((c) => c && typeof c === 'object');
}

function parseImageCreation(c) {
  const img = c.image;
  if (!img || typeof img !== 'object') return null;
  const src = img.image_ori_raw || img.image_ori || img.image_preview;
  if (!src || typeof src.url !== 'string' || !src.url) return null;
  const placeholder = img.placeholder || {};
  // 小缩略图（约 384px，几十 KB）：用于秒显的模糊预览，原图加载完后由前端淡入替换
  let thumb = '';
  if (img.image_thumb && typeof img.image_thumb.url === 'string' && img.image_thumb.url) {
    thumb = toHttps(img.image_thumb.url.replace(/&amp;/g, '&'));
  }
  return {
    url: toHttps(src.url.replace(/&amp;/g, '&')),
    thumb,
    width: Number(src.width) || Number(placeholder.width) || 0,
    height: Number(src.height) || Number(placeholder.height) || 0,
    prompt: String((img.gen_params && img.gen_params.prompt) || ''),
  };
}

async function parseVideoCreation(c) {
  const v = c.video;
  if (!v || typeof v !== 'object' || !v.vid) return null;

  let model = null;
  if (typeof v.video_model === 'string' && v.video_model) {
    try {
      model = JSON.parse(v.video_model);
    } catch (e) {
      model = null;
    }
  } else if (v.video_model && typeof v.video_model === 'object') {
    model = v.video_model;
  }

  let url = '';
  let width = Number(v.width) || 0;
  let height = Number(v.height) || 0;
  let definition = '';
  let sizeBytes = 0;
  let poster = '';

  const list = model && model.video_list;
  const entries = [];
  if (list && typeof list === 'object') {
    for (const val of Object.values(list)) if (val && typeof val === 'object') entries.push(val);
  }
  const score = (e) => (Number(e.vwidth || e.width) || 0) * (Number(e.vheight || e.height) || 0);
  entries.sort((a, b) => score(b) - score(a) || (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));

  const keySeed = String((model && model.key_seed) || '');
  for (const e of entries) {
    const decoded = await decodeMainUrl(e.main_url || e.play_url || e.backup_url_1, keySeed);
    if (decoded) {
      url = decoded;
      width = Number(e.vwidth || e.width) || width;
      height = Number(e.vheight || e.height) || height;
      definition = String(e.definition || '');
      sizeBytes = Number(e.size) || 0;
      break;
    }
  }
  if (!url && model && model.fallback_api) {
    // Newer payloads may only expose fallback_api; call it and decode main_url
    try {
      const resp = await upstreamFetch(toHttps(String(model.fallback_api)), { headers: { 'user-agent': UA } });
      const payload = await resp.json();
      const data =
        (payload && payload.video_info && payload.video_info.data) ||
        (payload && payload.data && payload.data.video_info && payload.data.video_info.data) ||
        (payload && payload.data) ||
        payload ||
        {};
      const fEntries = [];
      const raw = data.video_list;
      if (raw && typeof raw === 'object') {
        for (const val of Object.values(raw)) if (val && typeof val === 'object') fEntries.push(val);
      }
      fEntries.sort(
        (a, b) => (Number(b.vwidth) || 0) * (Number(b.vheight) || 0) - (Number(a.vwidth) || 0) * (Number(a.vheight) || 0)
      );
      for (const e of fEntries) {
        const decoded = await decodeMainUrl(e.main_url || e.play_url, String(data.key_seed || keySeed));
        if (decoded) {
          url = decoded;
          width = Number(e.vwidth || e.width) || width;
          height = Number(e.vheight || e.height) || height;
          definition = String(e.definition || '');
          sizeBytes = Number(e.size) || 0;
          break;
        }
      }
    } catch (e) {
      /* fall through to the app download url */
    }
  }
  if (!url && typeof v.download_url === 'string' && v.download_url) url = v.download_url;
  if (!url) return null;

  if (model && model.poster_url) poster = toHttps(String(model.poster_url));
  else if (v.cover) {
    const cp = v.cover.image_preview || v.cover.image_ori || v.cover.image_thumb;
    if (cp && cp.url) poster = toHttps(String(cp.url));
  }
  if (!definition) definition = String((model && model.auto_definition) || '');

  return {
    url: toHttps(url),
    poster,
    duration: Number(v.duration) || 0,
    width,
    height,
    definition,
    size_bytes: sizeBytes,
    vid: String(v.vid),
  };
}

// Walk a full share payload and collect every image + video
export async function parseThread(shareJson) {
  const images = [];
  const videos = [];
  const seenVid = new Set();
  const seenImg = new Set();

  const snapshots = [];
  const data = shareJson && shareJson.data;
  const msList = data && data.message_snapshot && data.message_snapshot.message_list;
  if (Array.isArray(msList)) snapshots.push(...msList);
  const threadList = data && data.thread_message_list;
  if (threadList && typeof threadList === 'object') {
    for (const conv of Object.values(threadList)) if (Array.isArray(conv)) snapshots.push(...conv);
  }

  for (const msg of snapshots) {
    if (!msg || typeof msg !== 'object') continue;
    let blocks = [];
    if (Array.isArray(msg.content_block)) blocks = msg.content_block;
    else if (typeof msg.content_block === 'string') {
      try {
        blocks = JSON.parse(msg.content_block);
      } catch (e) {
        blocks = [];
      }
    }
    for (const b of blocks) {
      if (!b || typeof b !== 'object') continue;
      const content = b.content_v2 != null ? b.content_v2 : b.content;
      for (const creation of eachCreation(content)) {
        if (creation.image) {
          const item = parseImageCreation(creation);
          if (item && !seenImg.has(item.url)) {
            seenImg.add(item.url);
            images.push(item);
          }
        } else if (creation.video) {
          const item = await parseVideoCreation(creation);
          if (item && !seenVid.has(item.vid)) {
            seenVid.add(item.vid);
            videos.push(item);
          }
        }
      }
    }
  }
  return { images, videos };
}

// ---------------- public entry point ----------------

export async function handleParse(rawUrl) {
  const shareId = extractShareId(rawUrl);
  const data = await fetchShareData(shareId);
  const result = await parseThread(data);
  if (!result.images.length && !result.videos.length) {
    throw new ParseError(
      'No downloadable AI images or videos found in this conversation. Make sure the shared conversation contains generated media.',
      'no_media'
    );
  }
  return { success: true, share_id: shareId, images: result.images, videos: result.videos };
}

// ---------------- download proxy guards ----------------

export function isAllowedMediaUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch (e) {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const host = (u.hostname || '').toLowerCase();
  return MEDIA_HOST_SUFFIXES.some((s) => host === s || host.endsWith('.' + s));
}

export function safeFilename(name, fallback) {
  const cleaned = String(name || '')
    .replace(/[^\w.\- ]/g, '')
    .replace(/\s+/g, '-')
    .slice(0, 60);
  return cleaned || fallback;
}

export const MEDIA_UA = UA;
export const MEDIA_HOSTS = MEDIA_HOST_SUFFIXES;
