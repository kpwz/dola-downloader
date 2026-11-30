// POST /api/parse  { "url": "https://www.dola.com/thread/xxxx" }
// GET  /api/parse?url=https://www.dola.com/thread/xxxx
import { handleParse, ParseError } from '../_lib/dola.js';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

export const onRequest = async (context) => {
  const request = context.request;

  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });

  if (request.method !== 'POST' && request.method !== 'GET') {
    return new Response(JSON.stringify({ success: false, error: 'method_not_allowed' }), {
      status: 405,
      headers: JSON_HEADERS,
    });
  }

  let url = '';
  try {
    if (request.method === 'GET') {
      url = new URL(request.url).searchParams.get('url') || '';
    } else {
      const body = await request.json();
      url = String((body && body.url) || '');
    }
  } catch (e) {
    return new Response(JSON.stringify({ success: false, error: 'bad_request', message: 'Body must be JSON with a "url" field.' }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }

  try {
    const result = await handleParse(url);
    return new Response(JSON.stringify(result), { headers: JSON_HEADERS });
  } catch (e) {
    if (e instanceof ParseError) {
      const status = e.code === 'bad_url' ? 400 : e.code === 'geo_blocked' ? 451 : 422;
      return new Response(JSON.stringify({ success: false, error: e.code, message: e.message }), {
        status,
        headers: JSON_HEADERS,
      });
    }
    return new Response(JSON.stringify({ success: false, error: 'internal', message: 'Parsing failed unexpectedly. Please try again later.' }), {
      status: 500,
      headers: JSON_HEADERS,
    });
  }
};
