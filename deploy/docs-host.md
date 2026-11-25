# docs.everytick.xyz (set up 2026-11-14)

The docs are pages of the app (`web/app/docs`, text in `web/features/docs/content.ts`). They are served at
`everytick.xyz/docs/<page>` by the release like any other page. `docs.everytick.xyz` is a second CloudFront
distribution **in front of everytick.xyz**; the main distribution (E3KOS3KC2FYLML, 25 behaviors, full) was not changed.

| What | Value |
|---|---|
| Distribution | `E1NYLS47R0XD58`, `d2kox6zz6jxnjm.cloudfront.net`, alias `docs.everytick.xyz` |
| Certificate | ACM us-east-1, `docs.everytick.xyz`, validated by DNS |
| Origin | `everytick.xyz`, https only (so the Host the site sees is its own, and its certificate matches) |
| Default behavior | cache policy `et-assets-q` (stores as long as the site says: 30 s a page, a year a hashed asset; the query is in the key), origin request policy `et-docs-rsc` (the five headers Next reads to answer a page as data, all query strings, no cookies) |
| `/api/*` | never stored; cookies passed; Host is the site's |
| Function (viewer request) | `et-docs-host`, below |
| DNS (Vercel, team paddy4) | `docs` CNAME → the distribution; `_b434dcb8….docs` CNAME → ACM validation |

## The function
```js
function handler(event) {
  var r = event.request, u = r.uri, h = r.headers;
  // A page asked for as data (Next's RSC request) names itself in the query (?_rsc=), which is part of the stored key.
  // Without it the answer would be stored as the page itself: such a request is answered as a page.
  if (h['rsc'] && !(r.querystring && r.querystring['_rsc'])) { delete h['rsc']; delete h['next-router-state-tree']; delete h['next-router-prefetch']; delete h['next-router-segment-prefetch']; delete h['next-url']; }
  if (u === '/' || u === '') { r.uri = '/docs'; return r; }
  if (/^\/(docs(\/|$)|_next\/|fonts\/|logos\/|api\/|icon\.svg$|favicon)/.test(u)) return r;
  if (u !== '/os' && /^\/[a-z0-9-]+$/.test(u)) { r.uri = '/docs' + u; return r; }
  return { statusCode: 302, statusDescription: 'Found', headers: { location: { value: 'https://everytick.xyz' + u }, 'cache-control': { value: 'no-store' } } };
}
```
So `docs.everytick.xyz/perps` and `docs.everytick.xyz/docs/perps` are the same page, `/` is the first page, and
anything that is not the docs (`/os`, a path with a slash) goes to everytick.xyz.

## What a release has to do
Nothing. A page changes on the docs host within 30 s of the release (plus up to 300 s served stale while it is
re-read). To see it at once: invalidate `/*` on `E1NYLS47R0XD58`.

## Checked
`/`, `/perps`, `/docs/fees` → 200; `/os` → 302 to everytick.xyz; an unknown page → 404; a data request with its
key → `text/x-component`, the same header without a key → the page (so a page cannot be stored as data);
opened in Chrome, moved between pages, no errors.
