(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const fmt = n => Number(n).toLocaleString('en-US');
  let buf = null, order = [], chats = [], groups = [], keep = new Set(), opened = new Set(), washing = 0, opening = 0, edits = 0, account = null;

  const showError = e => { const m = e.message[0].toUpperCase() + e.message.slice(1); $('err').textContent = /[.!?]$/.test(m) ? m : m + '.'; $('err').classList.remove('hidden'); };
  function step(n) { ['s1', 's2', 's3', 's4', 's5'].forEach((id, i) => { $(id).classList.toggle('done', i < n - 1); $(id).classList.toggle('active', i === n - 1); }); }

  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const plural = (n, word) => `${fmt(n)} ${word}${n === 1 ? '' : 's'}`;

  function sections() {
    const of = test => chats.filter(test);
    return [
      { key: 'dm', title: 'Direct messages', chats: of(c => c.kind === 'dm') },
      { key: 'group', title: 'Group chats', chats: of(c => c.kind === 'group') },
      ...order.map((s, i) => ({ key: s.id, title: s.name || 'Unnamed server', chats: of(c => c.gid === s.id), at: i })),
      { key: 'left', title: 'Servers you left', chats: of(c => c.kind === 'left') },
    ].filter(sec => sec.chats.length);
  }

  function render() {
    const secs = sections(), firstServer = secs.find(sec => sec.at !== undefined);
    groups = secs.map(sec => {
      const all = el('input', { type: 'checkbox', className: 'all' });
      all.setAttribute('aria-label', `Delete all of ${sec.title}`);
      all.onchange = () => { for (const c of sec.chats) all.checked ? keep.delete(c.id) : keep.add(c.id); changed(); };
      const list = el('ul', { className: 'chats', id: 'chats-' + sec.key });
      const toggle = el('button', { className: 'open', type: 'button' }, el('span', { className: 'title', textContent: sec.title }));
      toggle.setAttribute('aria-controls', list.id);
      toggle.onclick = () => { opened.has(sec.key) ? opened.delete(sec.key) : opened.add(sec.key); filter(); };
      const total = sec.chats.reduce((n, c) => n + c.messages, 0);
      const count = el('span', { className: 'count num' });
      const head = el('div', { className: 'head' }, all, toggle, count);
      if (sec.at !== undefined) {
        const i = sec.at, label = sec.title;
        const btn = (text, title, disabled, fn) => { const b = el('button', { className: 'icon', type: 'button', textContent: text, title, disabled, onclick: fn }); b.setAttribute('aria-label', `${title}: ${label}`); return b; };
        head.append(el('span', { className: 'moves' }, btn('Top', 'Move to the top', i === 0, () => toTop(i)), btn('↑', 'Move up', i === 0, () => move(i, -1)), btn('↓', 'Move down', i === order.length - 1, () => move(i, 1))));
      }
      const rows = sec.chats.map(c => {
        const box = el('input', { type: 'checkbox', onchange: () => { box.checked ? keep.delete(c.id) : keep.add(c.id); changed(); } });
        box.dataset.id = c.id;
        return { c, box, li: list.appendChild(el('li', {}, el('label', {}, box, el('span', { className: 'name', textContent: c.name || 'Unnamed chat' }), el('span', { className: 'count num', textContent: fmt(c.messages) }, el('span', { className: 'sr', textContent: ' messages' }))))) };
      });
      const wrap = el('div', { className: 'group' }, head, list);
      wrap.dataset.key = sec.key;
      return { sec, all, toggle, list, rows, wrap, count, total };
    });
    $('groups').replaceChildren(...groups.flatMap(g => g.sec === firstServer ? [el('h3', { className: 'muted', textContent: 'Servers, done in this order' }), g.wrap] : [g.wrap]),
      el('p', { className: 'muted hidden', id: 'nomatch', textContent: 'No chat or server matches.' }));
    filter(); refresh();
  }

  function filter() {
    const q = $('filter').value.trim().toLowerCase();
    for (const g of groups) {
      const hit = !q || g.sec.title.toLowerCase().includes(q);
      let any = false;
      for (const r of g.rows) { const show = hit || (r.c.name || '').toLowerCase().includes(q); r.li.hidden = !show; any = any || show; }
      const open = opened.has(g.sec.key) || (!!q && any);
      g.wrap.hidden = !any; g.list.hidden = !open; g.toggle.setAttribute('aria-expanded', String(open));
    }
    $('nomatch').classList.toggle('hidden', !groups.length || groups.some(g => !g.wrap.hidden));
  }

  function refresh() {
    if (!buf) { $('picked').textContent = ''; $('save').disabled = true; washing = 0; return; }
    let msgs = 0, n = 0;
    for (const g of groups) {
      let kept = 0;
      for (const r of g.rows) { const on = !keep.has(r.c.id); r.box.checked = on; if (on) { msgs += r.c.messages; n++; } else kept++; }
      g.all.checked = kept === 0; g.all.indeterminate = kept > 0 && kept < g.rows.length;
      const n2 = g.rows.length;
      g.count.textContent = (kept ? `${fmt(n2 - kept)} of ${plural(n2, 'chat')} ticked` : plural(n2, 'chat')) + ` · ${plural(g.total, 'message')}`;
    }
    washing = msgs;
    $('picked').textContent = !msgs ? 'Nothing is ticked, so there is nothing to delete.'
      : `Deleting ${plural(msgs, 'message')} in ${plural(n, 'chat')}.` + (keep.size ? ` Keeping ${plural(keep.size, 'chat')} as they are.` : '');
    $('save').disabled = !buf || !msgs;
  }

  const changed = () => { edits++; $('saved').classList.add('hidden'); refresh(); };
  const focusMove = (key, k) => { const b = $('groups').querySelector(`[data-key="${key}"] .moves`).children; (b[k].disabled ? [...b].find(x => !x.disabled) : b[k])?.focus(); };

  function move(i, d) {
    [order[i], order[i + d]] = [order[i + d], order[i]];
    edits++; render(); focusMove(order[i + d].id, d < 0 ? 1 : 2); $('saved').classList.add('hidden');
  }

  function toTop(i) {
    order.unshift(...order.splice(i, 1));
    edits++; render(); focusMove(order[0].id, 1); $('saved').classList.add('hidden');
  }

  async function open(file) {
    $('err').classList.add('hidden'); $('summary').classList.add('hidden'); $('saved').classList.add('hidden');
    buf = null; chats = []; order = []; keep = new Set(); render();  // the old list must not be savable while a new zip loads or after it fails
    const mine = ++opening;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer().catch(() => { throw new Error('Could not read that file. Drop the zip itself, not a folder. If the zip is several GB, request your data again with only Account and Messages selected.'); }));
      const { summary } = await Prepare.buildIds(bytes);
      if (mine !== opening) return;  // a newer file was dropped meanwhile
      if (!summary.total) throw new Error('This package has no messages in it. Request your data again with Messages selected.');
      buf = bytes;
      order = summary.servers.slice(); chats = summary.chats; account = summary.account; $('reach').replaceChildren(); keep = new Set(); opened = new Set(); $('filter').value = '';
      $('f-total').textContent = fmt(summary.total); $('f-dms').textContent = fmt(summary.dms);
      $('f-groups').textContent = fmt(summary.groupDms); $('f-servers').textContent = fmt(summary.servers.length);
      $('f-left').textContent = fmt(summary.leftChannels);
      $('f-account').textContent = `Account ID ${summary.account}. Bivod only accepts this list on that account.`;
      $('summary').classList.remove('hidden');
      render(); step(3); $('drop').classList.add('small');  // the suggested server order is fine as it is
    } catch (e) {
      if (mine !== opening) return;
      showError(e); $('save').disabled = true; step(1);
    }
  }

  const REACH = {
    'no access': { group: ['Group chats you left', 'Ask someone in each to add you back, then press Retry out-of-reach.'],
      left: ['Servers you left', 'Rejoin each server, then press Retry out-of-reach.'],
      server: ['Channels you can no longer see', 'Ask a moderator of that server for access, then press Retry out-of-reach.'],
      dm: ['Direct messages Bivod can no longer reach', 'Only Discord can remove these: send them the leftovers report.'] },
    'archived thread': ['Archived threads', 'Reopen each thread (sending any message in it reopens it, or ask a moderator), then press Retry out-of-reach. Delete the message you sent to reopen it yourself; it is not in your list.'],
    'locked thread': ['Locked threads', 'Ask a moderator to unlock each one, then press Retry out-of-reach.'],
    'channel deleted': ['Deleted chats', 'Only Discord can remove these: send them the leftovers report.'],
    'no permission': ['Chats where Discord refused permission', 'Ask a moderator of that server to delete them.'],
  };
  $('leftovers').onchange = async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    const out = $('reach'), fail = m => out.replaceChildren(el('p', { className: 'error', textContent: m }));
    if (!buf) return fail('Choose your data package in step 1 first.');
    let rep = null;
    try { rep = JSON.parse(await f.text()); } catch (err) { }
    if (!rep || !Array.isArray(rep.unreachableChannels) || !Array.isArray(rep.failedMessages)) return fail('That is not a leftovers report from Bivod.');
    if (rep.account !== account) return fail('This report is for a different account than this data package.');
    const byId = new Map(chats.map(c => [c.id, c])), servers = new Map(order.map(s => [s.id, s.name])), groups = new Map();
    for (const u of rep.unreachableChannels) {
      if (!u || typeof u.channel !== 'string' || typeof u.reason !== 'string' || !Array.isArray(u.messageIds)) continue;
      const c = byId.get(u.channel), kind = c ? c.kind : '', key = u.reason + '|' + kind;
      if (!groups.has(key)) groups.set(key, { reason: u.reason, kind, rows: [], n: 0 });
      const g = groups.get(key); g.rows.push({ c, n: u.messageIds.length }); g.n += u.messageIds.length;
    }
    const parts = [...groups.values()].sort((a, b) => b.n - a.n).flatMap(g => {
      const r = REACH[g.reason], [title, advice] = Array.isArray(r) ? r : (r && r[g.kind]) || [`Other (${g.reason})`, 'Press Retry out-of-reach later.'];
      const rows = g.rows.sort((a, b) => b.n - a.n).map(({ c, n }) => el('li', {},
        el('span', { className: 'name', textContent: !c ? 'A chat not in this package' : (c.name || 'Unnamed chat') + (c.kind === 'server' && servers.get(c.gid) ? ' in ' + servers.get(c.gid) : '') }),
        el('span', { className: 'count num', textContent: plural(n, 'message') })));
      return [el('h3', { textContent: `${title}: ${plural(g.n, 'message')} in ${plural(g.rows.length, 'chat')}` }), el('p', { className: 'muted', textContent: advice }), el('ul', {}, ...rows)];
    });
    const failed = Number.isInteger(rep.failedTotal) ? rep.failedTotal : rep.failedMessages.length;
    if (failed) parts.push(el('p', { textContent: `${plural(failed, 'message')} failed with an error. Retry out-of-reach tries each of those chats again from its first failed message.` }));
    out.replaceChildren(...(parts.length ? parts : [el('p', { textContent: 'Nothing was out of reach.' })]));
  };
  $('filter').oninput = filter;
  const shown = () => groups.flatMap(g => g.rows.filter(r => !r.li.hidden).map(r => r.c.id));  // while searching, only what the search shows
  $('all').onclick = () => { for (const id of shown()) keep.delete(id); changed(); };
  $('none').onclick = () => { for (const id of shown()) keep.add(id); changed(); };
  $('zip').onchange = e => { if (e.target.files[0]) open(e.target.files[0]); e.target.value = ''; };
  for (const ev of ['dragover', 'drop']) document.addEventListener(ev, e => e.preventDefault());  // a zip dropped outside the box must not navigate away
  const drop = $('drop');
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) open(e.dataTransfer.files[0]); };

  $('save').onclick = async () => {
    $('save').disabled = true;
    const mine = opening, at = edits;
    try {
      const result = (await Prepare.buildIds(buf, order.map(s => s.id), [...keep])).file;
      if (at !== edits) throw new Error('The ticks changed while saving, so nothing was saved. Press Save again.');
      const d = new Date(), pad = n => String(n).padStart(2, '0');
      const name = `ids-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.json`;  // a second save must never be mistaken for the first
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(result)], { type: 'application/json' }));
      a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      if (mine === opening) { $('saved').textContent = `Saved ${fmt(result.total)} IDs in ${fmt(result.channels.length)} chats as ${name}. Use this file in Bivod.`; $('saved').classList.remove('hidden'); step(4); }
    } catch (e) { showError(e); }
    if (mine === opening) $('save').disabled = !washing;  // a newer zip is still loading otherwise
  };
  $('copy').onclick = async () => {
    const src = window.__bivodSource;
    if (!src) { $('copied').textContent = 'bivod.js must be in the same folder as this page.'; return; }
    try { await navigator.clipboard.writeText(src); }
    catch (e) {
      const t = Object.assign(document.createElement('textarea'), { value: src });
      document.body.append(t); t.select(); const ok = document.execCommand('copy'); t.remove();
      if (!ok) { $('copied').textContent = 'Copying is blocked here. Open bivod.js in Notepad, select all and copy it instead.'; return; }
    }
    $('copied').textContent = 'Copied. Now paste it into the Discord console.';
  };
})();
