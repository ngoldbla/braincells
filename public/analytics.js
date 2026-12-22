// Vercel Web Analytics: strip query strings and hashes before a page view is sent.
window.vaq = window.vaq || [];
window.va = window.va || ((...args) => window.vaq.push(args));
window.va('beforeSend', (event) => {
  const url = new URL(event.url);
  url.search = '';
  url.hash = '';
  return { type: event.type, url: url.toString() };
});
