export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Serve clean SVG icon directly on /favicon.ico probes to prevent 404 console errors
    if (url.pathname === '/favicon.ico') {
      const iconReq = new Request(new URL('/icon.svg', url.origin), request);
      const iconRes = await env.ASSETS.fetch(iconReq);
      if (iconRes.ok) {
        const headers = new Headers(iconRes.headers);
        headers.set('Content-Type', 'image/svg+xml');
        headers.set('Cache-Control', 'public, max-age=86400');
        return new Response(iconRes.body, { status: 200, headers });
      }
      return new Response(null, { status: 204 });
    }

    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);

    if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/fonts/')) {
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (url.pathname === '/sw.js' || url.pathname === '/' || url.pathname.endsWith('.html')) {
      headers.set('Cache-Control', 'no-cache');
    } else if (url.pathname === '/manifest.webmanifest' || url.pathname === '/icon.svg') {
      headers.set('Cache-Control', 'public, max-age=86400');
    }

    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  }
};
