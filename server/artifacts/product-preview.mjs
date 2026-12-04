// Preview one row per product table so the transcript can show a representative
// sample from an existing report without fetching any retailer on chat open.
export function productPreview(markdown) {
  const lines = markdown.split(/\r?\n/);
  const items = [];
  const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
  for (let i = 0; i + 2 < lines.length && items.length < 8; i++) {
    if (!lines[i].startsWith('|') || !/^\|[\s:|-]+\|$/.test(lines[i + 1])) continue;
    const headers = cells(lines[i]).map(cell => cell.toLowerCase());
    if (!['product', 'store', 'price', 'source'].every(key => headers.includes(key))) continue;
    for (let row = i + 2; row < lines.length && lines[row].startsWith('|'); row++) {
      const entry = Object.fromEntries(cells(lines[row]).map((cell, col) => [headers[col], cell]));
      if (Object.values(entry).some(value => value.length > 800)) continue;
      if (!entry.product || !entry.price || (entry.verified && entry.verified.toLowerCase() !== 'yes')) continue;
      const url = entry.source.match(/^\[[^\]]*\]\((https:\/\/[^)\s]+)\)$/)?.[1];
      if (!url) continue;
      const image = entry.image?.match(/^!\[[^\]]*\]\((https:\/\/[^)\s]+)\)$/)?.[1];
      const detail = [entry['unit price'], entry.checked, entry.branch && 'Branch ' + entry.branch, entry.note].filter(Boolean).join(' · ');
      items.push({ name: entry.product, store: entry.store, size: entry.pack, price: entry.price, unitPrice: detail, url, image });
      break;
    }
  }
  return items.length ? { title: 'Selections from the saved comparison', items } : null;
}
