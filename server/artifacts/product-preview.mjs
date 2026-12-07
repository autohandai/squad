// A bounded sample from the saved file. Never fetch a store or recompute the
// basket when someone opens an old chat.
export function productPreview(markdown) {
  const lines = markdown.split(/\r?\n/);
  const selections = new Map();
  const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
  let heading = '';
  for (let i = 0; i + 2 < lines.length; i++) {
    if (/^#{1,6}\s/.test(lines[i])) heading = lines[i].replace(/^#{1,6}\s+/, '').trim();
    if (!lines[i].startsWith('|') || !/^\|[\s:|-]+\|$/.test(lines[i + 1])) continue;
    const headers = cells(lines[i]).map(cell => cell.toLowerCase());
    if (!['product', 'store', 'price', 'source'].every(key => headers.includes(key))) continue;
    const rows = [];
    let end = i + 2;
    while (end < lines.length && lines[end].startsWith('|')) {
      const entry = Object.fromEntries(cells(lines[end++]).map((cell, col) => [headers[col], cell]));
      if (Object.values(entry).some(value => value.length > 800)) continue;
      if (!entry.product || !entry.price || (entry.verified && entry.verified.toLowerCase() !== 'yes')) continue;
      const url = entry.source?.match(/^\[[^\]]*\]\((https:\/\/[^)\s]+)\)$/)?.[1];
      if (!url) continue;
      const image = entry.image?.match(/^!\[[^\]]*\]\((https:\/\/[^)\s]+)\)$/)?.[1];
      const detail = [entry['unit price'], entry.checked, entry.branch && 'Branch ' + entry.branch, entry.note].filter(Boolean).join(' · ');
      rows.push({ group: entry.item || heading || 'Table ' + i, item: { name: entry.product, store: entry.store, size: entry.pack, price: entry.price, unitPrice: detail, url, image } });
    }
    // If the report explicitly names a like-for-like choice and its price,
    // prefer that row to a larger pack sorted first by unit price.
    while (end < lines.length && !lines[end].trim()) end++;
    const recommendation = /^\*\*Cheapest like-for-like\b/i.test(lines[end] || '') ? lines[end].toLowerCase() : '';
    const preferred = recommendation && rows.find(({ item }) => recommendation.includes(item.name.toLowerCase()) && recommendation.includes(item.price.toLowerCase()));
    for (const { group, item } of preferred ? [preferred, ...rows] : rows) {
      if (selections.size < 8 && !selections.has(group)) selections.set(group, item);
    }
  }
  return selections.size ? { title: 'Selections from the saved comparison', items: [...selections.values()] } : null;
}
