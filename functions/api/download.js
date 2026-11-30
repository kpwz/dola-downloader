// GET /api/download?url=<media-url>&name=<file.png>&inline=<0|1>
// Validates the media host against a whitelist, then proxies the file:
// forces https, forwards Range headers (so videos can seek), and adds
// Content-Disposition when it is meant as a download.
import { isAllowedMediaUrl, safeFilename, MEDIA_UA } from '../_lib/dola.js';

export const onRequestGet = async (context) => {
  const request = context.request;
  const q = new URL(request.url).searchParams;
  const target = q.get('url') || '';
  const inline = q.get('inline') === '1';
  const name = safeFilename(q.get('name') || '', inline ? 'media' : 'dola-media');

  if (!isAllowedMediaUrl(target)) {
    return new Response('URL not allowed', {
      status: 403,
      headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' },
    });
  }

  const httpsTarget = target.replace(/^http:/i, 'https:');

  const headers = { 'user-agent': MEDIA_UA, referer: 'https://www.dola.com/' };
  const range = request.headers.get('range');

  // 边缘缓存（生产环境生效）：图片文件在 Cloudflare 节点留副本，同图再次请求秒回。
  // 带 Range 的请求（视频拖动进度）与视频流不走缓存，保持断点语义。
  const useEdgeCache =
    typeof caches !== 'undefined' && caches && typeof caches.default === 'object' && !range;
  const cacheKey = new Request(httpsTarget);
  if (useEdgeCache) {
    try {
      const hit = await caches.default.match(cacheKey);
      if (hit) {
        const h = new Headers();
        h.set('content-type', hit.headers.get('content-type') || 'application/octet-stream');
        const len = hit.headers.get('content-length');
        if (len) h.set('content-length', len);
        h.set('cache-control', 'public, max-age=1800, stale-while-revalidate=60');
        h.set('accept-ranges', 'bytes');
        h.set('x-content-type-options', 'nosniff');
        if (!inline) h.set('content-disposition', 'attachment; filename="' + name + '"');
        return new Response(hit.body, { status: 200, headers: h });
      }
    } catch (e) {
      /* 缓存读取失败不影响主流程 */
    }
  }

  if (range) headers['range'] = range;

  let upstream;
  try {
    upstream = await fetch(httpsTarget, { headers, redirect: 'follow' });
  } catch (e) {
    return new Response('Failed to fetch media: ' + ((e && e.message) || 'network error'), {
      status: 502,
      headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' },
    });
  }

  if (!upstream.ok && upstream.status !== 206) {
    return new Response('Upstream responded ' + upstream.status, {
      status: 502,
      headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' },
    });
  }

  const contentType = upstream.headers.get('content-type') || 'application/octet-stream';

  // 只把完整的 200 图片响应写入边缘缓存
  if (useEdgeCache && upstream.status === 200 && contentType.startsWith('image/')) {
    try {
      const put = upstream.clone();
      if (context.waitUntil) context.waitUntil(caches.default.put(cacheKey, put));
      else await caches.default.put(cacheKey, put);
    } catch (e) {
      /* 缓存写入失败不影响主流程 */
    }
  }

  const respHeaders = new Headers({
    'content-type': contentType,
    'cache-control': 'public, max-age=1800, stale-while-revalidate=60',
    'accept-ranges': 'bytes',
    'x-content-type-options': 'nosniff',
  });
  const len = upstream.headers.get('content-length');
  if (len) respHeaders.set('content-length', len);
  const cr = upstream.headers.get('content-range');
  if (cr) respHeaders.set('content-range', cr);
  if (!inline) respHeaders.set('content-disposition', 'attachment; filename="' + name + '"');

  return new Response(upstream.body, { status: upstream.status, headers: respHeaders });
};
