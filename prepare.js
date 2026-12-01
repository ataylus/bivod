// Reads a Discord data package zip in the browser and builds Bivod's ID list.
// No network, no libraries. Uses only IDs, types and server names; message text is never shown or saved.
(() => {
  'use strict';
  const SNOWFLAKE = /^\d{15,21}$/;

  async function unzip(buf, wanted) {
    const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('not a zip file');
    const count = v.getUint16(eocd + 10, true);
    let p = v.getUint32(eocd + 16, true);
    if (count === 0xffff || p === 0xffffffff) throw new Error('this package is too big to read (over 4 GB or 65,535 files); request your data again with only Account and Messages selected');
    const dec = new TextDecoder();
    const out = new Map();
    for (let n = 0; n < count; n++) {
      if (v.getUint32(p, true) !== 0x02014b50) throw new Error('broken zip directory');
      const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true);
      const nameLen = v.getUint16(p + 28, true), extra = v.getUint16(p + 30, true), comment = v.getUint16(p + 32, true);
      const local = v.getUint32(p + 42, true);
      const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + extra + comment;
      if (!wanted(name)) continue;
      if (v.getUint32(local, true) !== 0x04034b50) throw new Error('broken zip entry ' + name);
      const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const raw = buf.subarray(start, start + size);
      let bytes;
      if (method === 0) bytes = raw;
      else if (method === 8) bytes = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      else throw new Error(`unsupported compression ${method} in ${name}`);
      out.set(name, dec.decode(bytes));
    }
    return out;
  }

  // big IDs lose precision as JS numbers; keep the original digits
  function parseExact(text) {
    return JSON.parse(text, (k, val, ctx) => {
      if (typeof val === 'number' && !Number.isSafeInteger(val)) {
        if (!ctx || typeof ctx.source !== 'string') throw new Error('this browser is too old to read IDs exactly; use a current Chrome, Edge or Firefox');
        return ctx.source;
      }
      return val;
    });
  }

  function csvFirstColumn(text) {
    const ids = [];
    let field = '', q = false, col = 0, row = 0;
    for (let i = 0; i <= text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"' && text[i + 1] === '"') { if (col === 0) field += '"'; i++; } else if (c === '"') q = false; else if (col === 0) field += c; continue; }
      if (c === '"') q = true;
      else if (c === ',') col++;
      else if (c === '\n' || c === undefined) { if (row++ > 0 && field.trim()) ids.push(field.trim()); field = ''; col = 0; }
      else if (c !== '\r' && col === 0) field += c;
    }
    return ids;
  }

  let memo = null;  // the page builds twice (summary, then save); unzip once
  // skip: channel IDs the person chose to keep; their messages are left out of the list
  async function buildIds(buf, firstServers = [], skip = []) {
    const all = memo && memo.buf === buf ? memo.files : (memo = { buf, files: await unzip(buf, n => /^([^/]+\/)?(messages|account)\//i.test(n)) }).files;
    // a package unzipped and zipped again (Safari does the unzip) has everything inside one folder
    const top = [...all.keys()].map(n => n.match(/^([^/]+\/)?account\/user\.json$/i)).find(Boolean);
    if (!top) throw new Error('no Account/user.json: is this a Discord data package?');
    const cut = (top[1] || '').length;
    const files = new Map([...all].filter(([n]) => n.slice(0, cut) === (top[1] || '')).map(([n, t]) => [n.slice(cut), t]));
    const userFile = [...files.keys()].find(n => n.toLowerCase() === 'account/user.json');
    const account = String(parseExact(files.get(userFile)).id);
    const indexFile = [...files.keys()].find(n => n.toLowerCase() === 'messages/index.json');
    let index = {};
    try { index = (indexFile && parseExact(files.get(indexFile))) || {}; } catch (e) { }  // names only; a broken index must not block the list
    const chans = [], lower = new Map([...files.keys()].map(n => [n.toLowerCase(), n]));
    for (const name of [...files.keys()].sort()) {
      const m = name.match(/^(messages\/[^/]+\/)channel\.json$/i);
      if (!m) continue;
      const find = f => lower.get((m[1] + f).toLowerCase());
      const ch = parseExact(files.get(name));
      let ids;
      const json = find('messages.json'), csv = find('messages.csv');
      if (json) ids = parseExact(files.get(json)).map(x => String(x.ID));
      else if (csv) ids = csvFirstColumn(files.get(csv));
      else continue;
      const id = String(ch.id), dm = [1, 3, 'DM', 'GROUP_DM'].includes(ch.type);
      const gid = ch.guild && SNOWFLAKE.test(String(ch.guild.id)) ? String(ch.guild.id) : null;
      if (!SNOWFLAKE.test(id) || !ids.every(x => SNOWFLAKE.test(x))) throw new Error('unexpected id format in ' + name);
      if (new Set(ids).size !== ids.length) throw new Error('duplicate ids in ' + name);
      const listed = typeof index[id] === 'string' ? index[id] : '';
      const label = gid && typeof ch.name === 'string' ? '#' + ch.name : listed.replace(/^Direct Message with /, '') || (typeof ch.name === 'string' && ch.name) || '';
      chans.push({ group: dm ? 0 : gid ? 1 : 2, gid, server: ch.guild && typeof ch.guild.name === 'string' ? ch.guild.name : '', id, ids, label, dmKind: ch.type === 3 || ch.type === 'GROUP_DM' ? 'group' : dm ? 'dm' : null });
    }
    const size = new Map();
    for (const c of chans) if (c.group === 1 && c.ids.length) size.set(c.gid, (size.get(c.gid) || 0) + c.ids.length);
    const unknown = firstServers.filter(g => !size.has(g));
    if (unknown.length) throw new Error('servers not in package: ' + unknown.join(', '));
    const rank = new Map(firstServers.map((g, i) => [g, i]));
    for (const g of [...size.keys()].sort((a, b) => size.get(b) - size.get(a))) if (!rank.has(g)) rank.set(g, rank.size);
    chans.sort((a, b) => a.group - b.group || (rank.get(a.gid) ?? 0) - (rank.get(b.gid) ?? 0) || b.ids.length - a.ids.length);
    const known = new Set(chans.map(c => c.id)), lost = skip.filter(id => !known.has(id));
    if (lost.length) throw new Error('chats not in package: ' + lost.join(', '));
    const kept = new Set(skip), picked = chans.filter(c => c.ids.length && !kept.has(c.id));
    const total = picked.reduce((n, c) => n + c.ids.length, 0);
    const servers = [...size.keys()].map(g => ({ id: g, name: chans.find(c => c.gid === g).server, messages: size.get(g) }))
      .sort((a, b) => rank.get(a.id) - rank.get(b.id));
    const count = g => chans.filter(c => c.group === g);
    return {
      file: {
        account, total,
        channels: picked.map(c => [c.id, c.ids]),
        meta: picked.map(c => c.group === 1 ? { kind: 'server', server: String(c.server || 'Server').slice(0, 100) } : { kind: c.group === 2 ? 'left' : c.dmKind }),
      },
      summary: {
        account, total: chans.reduce((n, c) => n + c.ids.length, 0), channels: chans.length,
        chats: chans.filter(c => c.ids.length).map(c => ({ id: c.id, kind: c.group === 1 ? 'server' : c.group === 2 ? 'left' : c.dmKind, gid: c.gid, name: c.label, messages: c.ids.length })),
        dms: count(0).filter(c => c.dmKind === 'dm' && c.ids.length).length, groupDms: count(0).filter(c => c.dmKind === 'group' && c.ids.length).length,
        dmMessages: count(0).reduce((n, c) => n + c.ids.length, 0),
        servers, leftChannels: count(2).length, leftMessages: count(2).reduce((n, c) => n + c.ids.length, 0),
      },
    };
  }

  if (typeof module !== 'undefined') module.exports = { buildIds, csvFirstColumn, parseExact };
  else window.Prepare = { buildIds };
})();
