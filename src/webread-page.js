// Runs INSIDE the page (obscura fetch --eval). Returns JSON: { title, product, text }.
// Main content only: <main>/<article>/known content boxes, else the block with the most paragraph text;
// menus, headers, footers, sidebars, cookie banners and scripts removed. Product facts from the shop's own JSON-LD.
(() => {
  const product = [];
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    let j; try { j = JSON.parse(s.textContent); } catch { continue; }
    const all = [].concat(j, j && j['@graph'] || []);
    for (const x of all) {
      const t = [].concat(x && x['@type'] || []).join(',');
      if (!/Product/i.test(t)) continue;
      const offers = [].concat(x.offers || []).flatMap((o) => (o && o.offers ? [].concat(o.offers) : [o])).filter(Boolean);
      const prices = [...new Set(offers.map((o) => (o.price || o.lowPrice || '') + (o.priceCurrency ? ' ' + o.priceCurrency : '')).filter((p) => p.trim()))];
      product.push({ name: x.name || '', brand: (x.brand && (x.brand.name || x.brand)) || '', prices: prices.slice(0, 6),
        availability: [...new Set(offers.map((o) => String(o.availability || '').replace(/^https?:\/\/schema\.org\//, '')).filter(Boolean))].slice(0, 3),
        rating: x.aggregateRating ? `${x.aggregateRating.ratingValue} / ${x.aggregateRating.bestRating || 5} (${x.aggregateRating.reviewCount || x.aggregateRating.ratingCount || '?'} reviews)` : '',
        description: String(x.description || '').slice(0, 600) });
    }
  }
  const pick = () => {
    for (const sel of ['#mw-content-text', 'main', '[role="main"]', 'article', '#content', '.content', '#main']) {
      const el = document.querySelector(sel);
      if (el && el.innerText && el.innerText.trim().length > 200) return el;
    }
    let best = document.body, score = 0;
    for (const el of document.querySelectorAll('div, section')) {
      const s = [...el.querySelectorAll(':scope > p')].reduce((n, p) => n + (p.innerText || '').length, 0);
      if (s > score) { score = s; best = el; }
    }
    return best;
  };
  const root = pick().cloneNode(true);
  root.querySelectorAll('nav, header, footer, aside, script, style, noscript, svg, form, iframe, [role="navigation"], [role="banner"], [role="contentinfo"], [aria-hidden="true"], .navbox, .reflist, .mw-editsection, .toc, #toc, [class*="cookie"], [id*="cookie"], [class*="newsletter"]').forEach((e) => e.remove());
  const out = [];
  const walk = (el) => {
    for (const n of el.childNodes) {
      if (n.nodeType === 3) { const t = n.textContent.replace(/\s+/g, ' '); if (t) out.push(t); continue; } // keep lone spaces between inline words
      if (n.nodeType !== 1) continue;
      const tag = n.tagName;
      if (/^H[1-6]$/.test(tag)) { out.push('\n\n' + '#'.repeat(+tag[1]) + ' ' + n.textContent.replace(/\s+/g, ' ').trim() + '\n\n'); continue; }
      if (tag === 'LI') { out.push('\n- '); walk(n); continue; }
      if (tag === 'BR') { out.push('\n'); continue; }
      if (tag === 'TR') { out.push('\n' + [...n.children].map((c) => c.textContent.replace(/\s+/g, ' ').trim()).join(' | ')); continue; }
      const block = /^(P|DIV|SECTION|UL|OL|TABLE|BLOCKQUOTE|PRE|DL|DT|DD|FIGURE|FIGCAPTION)$/.test(tag);
      if (block) out.push('\n\n');
      walk(n);
      if (block) out.push('\n\n');
    }
  };
  walk(root);
  const text = out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/\[\d+\]/g, '').trim();
  return JSON.stringify({ title: document.title, product, text });
})()
