// Cloudflare Worker: locked-down CORS proxy for the DocuSign demo.
//
// Unlike the original demo's proxy (cors.jerrod.workers.dev, an open proxy
// belonging to someone else), this Worker only forwards requests to DocuSign
// hosts, so your OAuth codes, access tokens, and client secret never transit
// a third party's infrastructure.
//
// DEPLOY (no CLI needed):
// 1. Go to https://dash.cloudflare.com -> Workers & Pages -> Create -> "Create Worker".
// 2. Give it any name (e.g. "docusign-demo-proxy") -> Deploy.
// 3. Click "Edit code", delete the placeholder, paste this whole file in, click "Deploy".
// 4. Copy the Worker's URL (looks like https://docusign-demo-proxy.<your-subdomain>.workers.dev).
// 5. In config.js, set: corsProxy: 'https://docusign-demo-proxy.<your-subdomain>.workers.dev?'
//    (keep the trailing "?" - the app appends the target URL directly after it)

const ALLOWED_HOSTS = new Set([
  'account-d.docusign.com',
  'account.docusign.com',
  'demo.docusign.net',
  'www.docusign.net',
  'notary-d.docusign.net',
  'notary.docusign.net',
]);

function isAllowedHost(hostname) {
  if (ALLOWED_HOSTS.has(hostname)) return true;
  // Covers per-account eSignature hosts like na3.docusign.net, eu.docusign.net, etc.
  return /\.docusign\.net$/.test(hostname) || /\.docusign\.com$/.test(hostname);
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Max-Age': '86400',
};

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS_HEADERS });
    }

    const incoming = new URL(request.url);
    // The app calls `${WORKER_URL}?${targetUrl}`, so the target is
    // everything after the worker's own "?" - i.e. incoming.search minus "?".
    const targetRaw = incoming.search ? incoming.search.slice(1) : '';
    if (!targetRaw) {
      return new Response('Missing target URL. Usage: <worker>?<https://target-url>', {
        status: 400,
        headers: CORS_HEADERS,
      });
    }

    let target;
    try {
      target = new URL(decodeURIComponent(targetRaw));
    } catch (_) {
      try {
        target = new URL(targetRaw);
      } catch (__) {
        return new Response('Invalid target URL', { status: 400, headers: CORS_HEADERS });
      }
    }

    if (target.protocol !== 'https:' || !isAllowedHost(target.hostname)) {
      return new Response(`Target host not allowed: ${target.hostname}`, {
        status: 403,
        headers: CORS_HEADERS,
      });
    }

    const forwardHeaders = new Headers(request.headers);
    forwardHeaders.delete('host');
    forwardHeaders.delete('origin');
    forwardHeaders.delete('referer');

    const init = {
      method: request.method,
      headers: forwardHeaders,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
    };

    const upstream = await fetch(target.toString(), init);
    const responseHeaders = new Headers(upstream.headers);
    for (const [k, v] of Object.entries(CORS_HEADERS)) responseHeaders.set(k, v);

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  },
};
