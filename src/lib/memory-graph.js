export const MEMORY_KINDS = ['memory', 'lesson', 'decision', 'preference', 'discovery', 'artifact'];
export const MEMORY_COLORS = ['#518cce', '#bb7ace', '#d28c46', '#4a9f88', '#ca7086', '#829a44', '#7082c8', '#ae905c', '#4b9fac'];
// More hues for a squad with more members than the first nine (ADR-0368).
const MORE_COLORS = ['#c65f4a', '#5fa35a', '#9a6fd6', '#b58a1f', '#2f9fc4', '#c95fb0', '#6b8f7a', '#8a7a6b', '#5b74e0', '#d07a7a', '#3f8f6a', '#a77bb0', '#a3703a', '#6f9fd0', '#8f9a2f', '#b0567f'];
const HEX = /^#[0-9a-f]{6}$/i;
const hash = value => [...String(value)].reduce((result, character) => Math.imul(result ^ character.codePointAt(0), 16777619) >>> 0, 2166136261);
export const memoryColor = (id, preferred) => HEX.test(preferred || '') ? preferred : MEMORY_COLORS[hash(id) % MEMORY_COLORS.length];

/** A colour each: a chosen one, else the member's usual one, else the next free one when another member already has that. */
export function memberColors(members = [], saved = {}) {
  const colors = {}, palette = [...MEMORY_COLORS, ...MORE_COLORS], taken = new Set();
  const chosen = member => [saved[member.id], member.color].find(color => HEX.test(color || ''));
  for (const member of members) if (chosen(member)) { colors[member.id] = chosen(member); taken.add(colors[member.id].toLowerCase()); }
  for (const member of members) {
    if (colors[member.id]) continue;
    const usual = memoryColor(member.id);
    colors[member.id] = !taken.has(usual) ? usual : palette.find(color => !taken.has(color)) || usual;
    taken.add(colors[member.id]);
  }
  return colors;
}

/** The same fact, whatever its case, spacing or full stop. */
export const memoryKey = text => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The channel or group a memory belongs to: where it was learnt, else the first it was shared with. */
export const channelOf = record => record.origin?.channelId || record.channels?.[0] || '';
export const channelLabel = channel => !channel ? '' : channel.kind === 'group' ? channel.name : `#${channel.name}`;
/** Who can read a memory besides its owner. The whole team and project memories are not a list. */
export const memoryReaders = record => record.scope !== 'member' ? [] : [...new Set([...(record.workReaders || []), ...(record.sharedWith || [])])].filter(id => id !== record.ownerId);

/** Who reads it, in the words the list, the graph and the inspector all use. */
export function scopeLabel(record, channels = []) {
  if (record.scope === 'team') return 'Whole team';
  if (record.scope === 'project') return 'Project';
  const readers = memoryReaders(record);
  if (record.workReaders?.length) {
    const room = channels.find(item => item.id === channelOf(record));
    return room ? `Shared in ${channelLabel(room)}` : `Shared with ${readers.length}`;
  }
  if (readers.length) return `Shared with ${readers.length}`;
  return record.dreamReaders?.length ? 'Shared dream' : 'Private';
}

/** One row per fact: the copies other members keep fold into the first. */
export function foldCopies(records) {
  const rows = new Map();
  for (const record of records) {
    const key = memoryKey(record.text), row = rows.get(key);
    if (row) row.copies.push(record); else rows.set(key, { record, copies: [] });
  }
  return [...rows.values()];
}

/** Headings for a list in time order. */
export function memoryDay(record, now = Date.now()) {
  const time = Date.parse(record.updatedAt || record.createdAt || '');
  if (!Number.isFinite(time)) return 'No date';
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const days = Math.floor((start.getTime() - time) / 86_400_000) + 1;
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'This week';
  if (days < 31) return 'This month';
  return 'Earlier';
}

/** Text split at the words that were searched for: [text, isMatch] pairs. */
export function matchParts(text, query) {
  const words = [...new Set(String(query || '').toLowerCase().split(/\s+/).filter(word => word.length > 1))].sort((a, b) => b.length - a.length);
  if (!words.length) return [[String(text), false]];
  const pattern = new RegExp(`(${words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return String(text).split(pattern).filter(Boolean).map(part => [part, words.includes(part.toLowerCase())]);
}

/** Members who share sit next to each other, the largest circle of them first, so their lines stay short. */
function besideTheirOwn(entries, pairs) {
  if (!pairs.size) return entries;
  const near = new Map(entries.map(([id]) => [id, []]));
  for (const [key, count] of pairs) { const [a, b] = key.split('\0'); near.get(a).push([b, count]); near.get(b).push([a, count]); }
  const seen = new Set(), circles = [];
  for (const [id] of entries) {
    if (seen.has(id)) continue;
    const circle = [id]; seen.add(id);
    for (const at of circle) for (const [next] of near.get(at).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) if (!seen.has(next)) { seen.add(next); circle.push(next); }
    circles.push(circle);
  }
  const byId = new Map(entries.map(entry => [entry[0], entry]));
  return circles.sort((a, b) => b.length - a.length).flat().map(id => byId.get(id));
}

/** Stable clusters prevent the canvas jumping when records are refreshed. */
export function layoutMemoryGraph(records, members, groups, grouping = 'agent', colors = {}, channels = []) {
  const byMember = new Map(members.map(item => [item.id, item]));
  const byGroup = new Map(groups.map(item => [item.id, item]));
  const byChannel = new Map(channels.map(item => [item.id, item]));
  const buckets = new Map();
  for (const record of records) {
    const channel = channelOf(record);
    const key = grouping === 'kind' ? record.kind : grouping === 'group' ? record.groupId || '__ungrouped' : grouping === 'channel' ? (byChannel.has(channel) ? channel : '__nowhere') : record.ownerId || '__team';
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(record);
  }
  // A member who only reads what others learnt is part of the picture too.
  if (grouping === 'agent') for (const record of records) for (const reader of memoryReaders(record)) if (byMember.has(reader) && !buckets.has(reader)) buckets.set(reader, []);
  const pairs = new Map();
  // Members who read each other's memories, one line a pair, heavier the more they share.
  if (grouping === 'agent') for (const record of records) for (const reader of memoryReaders(record)) {
    if (!buckets.has(reader) || !buckets.has(record.ownerId)) continue;
    const key = [record.ownerId, reader].sort().join('\0');
    pairs.set(key, (pairs.get(key) || 0) + 1);
  }
  const ordered = besideTheirOwn([...buckets].sort(([a], [b]) => a.localeCompare(b)), pairs);
  const nodes = [], clusters = [], links = [];
  const columns = Math.max(1, Math.ceil(Math.sqrt(ordered.length * 1.45)));
  const rows = Math.ceil(ordered.length / columns);
  const radiusOf = entries => Math.min(130, 56 + Math.sqrt(entries.length) * 7);
  // As close as the largest cluster allows, so names stay readable when the whole squad is in view.
  const spacing = Math.min(290, 2 * Math.max(56, ...ordered.map(([, entries]) => radiusOf(entries))) + 74);
  for (let index = 0; index < ordered.length; index++) {
    const [id, entries] = ordered[index];
    const member = byMember.get(id), group = byGroup.get(id);
    const name = grouping === 'kind' ? `${id[0]?.toUpperCase()}${id.slice(1)}` : grouping === 'group' ? group?.name || 'Ungrouped' : grouping === 'channel' ? channelLabel(byChannel.get(id)) || 'Not from a channel' : member?.name || (id === '__team' ? 'Whole team' : 'Former member');
    const color = memoryColor(id, grouping === 'group' ? group?.color : colors[id] || member?.color);
    const x = (index % columns - (columns - 1) / 2) * spacing;
    const y = (Math.floor(index / columns) - (rows - 1) / 2) * spacing;
    const centerId = `cluster:${id}`;
    const radius = radiusOf(entries);
    clusters.push({ id: centerId, key: id, name, color, x, y, radius, count: entries.length });
    nodes.push({ id: centerId, x, y, radius: 22, color, title: name, cluster: true, clusterId: centerId, ...(grouping === 'agent' && member ? { member } : {}) });
    const sorted = [...entries].sort((a, b) => a.id.localeCompare(b.id));
    sorted.forEach((record, row) => {
      // A golden-angle spiral keeps large clusters legible without collisions
      // or a permanent force simulation running while the screen is idle.
      const angle = row * 2.399963229728653 + (hash(id) % 360) * Math.PI / 180;
      const distance = 45 + Math.sqrt((row + 1) / sorted.length) * (radius - 38);
      const ownColor = memoryColor(record.ownerId || '__team', colors[record.ownerId] || byMember.get(record.ownerId)?.color);
      nodes.push({ id: record.id, record, x: x + Math.cos(angle) * distance, y: y + Math.sin(angle) * distance, radius: record.pinned ? 8 : 6, color: ['agent', 'network', 'channel'].includes(grouping) ? ownColor : color, clusterId: centerId, title: record.title, shared: record.scope === 'member' && scopeLabel(record) !== 'Private' });
      links.push({ id: `owner:${record.id}`, from: centerId, to: record.id, relation: grouping === 'kind' ? 'kind' : grouping === 'group' ? 'group' : grouping === 'channel' ? 'channel' : 'owner', structure: true });
    });
  }
  for (const [key, count] of pairs) {
    const [from, to] = key.split('\0');
    links.push({ id: `shared:${key}`, from: `cluster:${from}`, to: `cluster:${to}`, relation: 'shared', shared: true, count, evidence: `${byMember.get(from)?.name || 'A member'} and ${byMember.get(to)?.name || 'a member'} share ${count} ${count === 1 ? 'memory' : 'memories'}` });
  }
  return { nodes, clusters, links };
}

export function fitMemoryGraph(nodes, width, height) {
  if (!nodes.length) return { x: width / 2, y: height / 2, scale: 1 };
  const xs = nodes.map(node => node.x), ys = nodes.map(node => node.y);
  const left = Math.min(...xs) - 70, right = Math.max(...xs) + 100;
  const top = Math.min(...ys) - 65, bottom = Math.max(...ys) + 65;
  const scale = Math.min(1.6, Math.max(0.12, Math.min(width / (right - left), height / (bottom - top)) * 0.88));
  return { scale, x: width / 2 - (left + right) / 2 * scale, y: height / 2 - (top + bottom) / 2 * scale };
}
/** Cluster names keep a readable size on screen however far out the view is, up to what their row has room for. */
export const clusterLabelSize = scale => Math.round(Math.min(30, Math.max(13, 12.5 / scale)) * 10) / 10;
