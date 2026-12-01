// node test-prepare.js                        self-contained tests on a generated package zip
// node test-prepare.js <zip> <ids.json> ...    also check real packages against known-good ID lists
const assert = require('assert');
const fs = require('fs');
const { buildIds, csvFirstColumn, parseExact } = require('./prepare.js');

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const deflate = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());

async function zip(files) {
  const parts = [], dir = [];
  let off = 0;
  for (const [i, [name, text]] of files.entries()) {
    const raw = new TextEncoder().encode(text), nm = new TextEncoder().encode(name);
    const method = i % 2 ? 8 : 0, data = method ? await deflate(raw) : raw;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(method, 8);
    h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(method, 10);
    c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, nm, data); dir.push(c, nm); off += 30 + nm.length + data.length;
  }
  const dirLen = dir.reduce((n, b) => n + b.length, 0);
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(dirLen, 12); e.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...parts, ...dir, e]));
}

const msgs = ids => '[\n' + ids.map(id => `{"ID": ${id}, "Timestamp": "2021-01-01 00:00:00", "Contents": "secret \\"ID\\": 1 text", "Attachments": ""}`).join(',\n') + '\n]';
const PACKAGE = [
  ['Account/user.json', '{"id": "100000000000000001", "username": "test"}'],
  ['Messages/index.json', '{"200000000000000010": "Direct Message with Sam", "200000000000000020": "Trip crew", "200000000000000030": "general, Big server", "200000000000000050": "old-chat, Gone server", "200000000000000060": null}'],
  ['Messages/c200000000000000010/channel.json', '{"id": "200000000000000010", "type": 1}'],
  ['Messages/c200000000000000010/messages.json', msgs(['300000000000000011', '300000000000000012'])],
  ['Messages/c200000000000000020/channel.json', '{"id": "200000000000000020", "type": "GROUP_DM"}'],
  ['Messages/c200000000000000020/messages.json', msgs(['300000000000000021', '300000000000000022', '300000000000000023'])],
  ['Messages/c200000000000000030/channel.json', '{"id": "200000000000000030", "type": 0, "name": "general", "guild": {"id": "400000000000000001", "name": "Big server"}}'],
  ['Messages/c200000000000000030/messages.json', msgs(['300000000000000031', '300000000000000032', '300000000000000033', '300000000000000034'])],
  ['Messages/c200000000000000040/channel.json', '{"id": "200000000000000040", "type": 0, "guild": {"id": "400000000000000002", "name": "Small server"}}'],
  ['Messages/c200000000000000040/messages.csv', 'ID,Timestamp,Contents,Attachments\n300000000000000041,2020,"a, ""quoted""\nmultiline",\n'],
  ['Messages/c200000000000000050/channel.json', '{"id": "200000000000000050", "type": 0}'],
  ['Messages/c200000000000000050/messages.json', msgs(['300000000000000051'])],
  ['Messages/c200000000000000060/channel.json', '{"id": "200000000000000060", "type": 1}'],
  ['Messages/c200000000000000060/messages.json', '[]'],
];

const tests = {
  async 'big ids keep every digit; csv with commas, quotes and newlines'() {
    assert.deepStrictEqual(parseExact('{"ID": 1234567890123456789, "n": 5}'), { ID: '1234567890123456789', n: 5 });
    assert.deepStrictEqual(csvFirstColumn('ID,T,C,A\n111111111111111111,2020,"hi, ""there""\nnext",\r\n222222222222222222,2021,x,\n'), ['111111111111111111', '222222222222222222']);
  },
  async 'generated package: order, ids, phases, summary'() {
    const { file, summary } = await buildIds(await zip(PACKAGE));
    assert.strictEqual(file.account, '100000000000000001');
    assert.strictEqual(file.total, 11);
    assert.deepStrictEqual(file.channels.map(c => c[0]), ['200000000000000020', '200000000000000010', '200000000000000030', '200000000000000040', '200000000000000050']);
    assert.deepStrictEqual(file.channels[2][1], ['300000000000000031', '300000000000000032', '300000000000000033', '300000000000000034']);
    assert.deepStrictEqual(file.meta.map(m => m.kind), ['group', 'dm', 'server', 'server', 'left']);
    assert.deepStrictEqual(file.meta[2], { kind: 'server', server: 'Big server' });
    assert(file.meta.every(m => m.kind === 'server' || !('server' in m)), 'only servers are named');
    assert.deepStrictEqual({ dms: summary.dms, groupDms: summary.groupDms, servers: summary.servers.map(s => s.name), left: summary.leftChannels },
      { dms: 1, groupDms: 1, servers: ['Big server', 'Small server'], left: 1 });
    assert(!JSON.stringify(file).includes('secret'), 'no message text in the output');
  },
  async 'server order can be chosen'() {
    const { file } = await buildIds(await zip(PACKAGE), ['400000000000000002']);
    assert.deepStrictEqual(file.meta.slice(2, 4).map(m => m.server), ['Small server', 'Big server']);
  },
  async 'refuses broken or foreign input with a clear message'() {
    await assert.rejects(buildIds(new Uint8Array(100)), /not a zip/);
    await assert.rejects(buildIds(await zip([['hello.txt', 'x']])), /data package/);
    await assert.rejects(buildIds(await zip(PACKAGE), ['999999999999999999']), /servers not in package/);
    const dup = PACKAGE.map(([n, t]) => n.endsWith('c200000000000000010/messages.json') ? [n, msgs(['300000000000000011', '300000000000000011'])] : [n, t]);
    await assert.rejects(buildIds(await zip(dup)), /duplicate/);
    const bad = PACKAGE.map(([n, t]) => n.endsWith('c200000000000000010/messages.json') ? [n, '[{"ID": "12; DROP"}]'] : [n, t]);
    await assert.rejects(buildIds(await zip(bad)), /unexpected id/);
  },
  async 'chats are named and listed; kept chats are left out of the file'() {
    const { summary } = await buildIds(await zip(PACKAGE));
    assert.deepStrictEqual(summary.chats.map(c => [c.kind, c.name, c.messages]),
      [['group', 'Trip crew', 3], ['dm', 'Sam', 2], ['server', '#general', 4], ['server', '', 1], ['left', 'old-chat, Gone server', 1]]);
    const { file } = await buildIds(await zip(PACKAGE), [], ['200000000000000010', '200000000000000030']);
    assert.deepStrictEqual(file.channels.map(c => c[0]), ['200000000000000020', '200000000000000040', '200000000000000050']);
    assert.deepStrictEqual(file.meta.map(m => m.kind), ['group', 'server', 'left']);
    assert.strictEqual(file.total, 5);
    assert(!JSON.stringify(file).includes('Sam') && !JSON.stringify(file).includes('Trip'), 'chat names stay out of the file');
    await assert.rejects(buildIds(await zip(PACKAGE), [], ['999999999999999999']), /chats not in package/);
    const none = (await buildIds(await zip(PACKAGE), [], summary.chats.map(c => c.id))).file;
    assert.deepStrictEqual([none.total, none.channels.length], [0, 0]);
  },
  async 'a server name that is not text does not break the list'() {
    const pkg = PACKAGE.map(([n, t]) => n.endsWith('c200000000000000040/channel.json') ? [n, '{"id": "200000000000000040", "type": 0, "guild": {"id": "400000000000000002", "name": 5}}'] : [n, t]);
    const { summary } = await buildIds(await zip(pkg));
    assert.strictEqual(summary.servers.find(s => s.id === '400000000000000002').name, '');
  },
  async 'a package re-zipped inside one folder still reads'() {
    const { file } = await buildIds(await zip(PACKAGE.map(([n, t]) => ['package/' + n, t])));
    assert.strictEqual(file.total, 11);
    assert.deepStrictEqual(file.meta.map(m => m.kind), ['group', 'dm', 'server', 'server', 'left']);
  },
  async 'a missing or broken index.json only loses names'() {
    for (const text of [null, 'null', '[]', '{not json']) {
      const pkg = PACKAGE.filter(([n]) => n !== 'Messages/index.json').concat(text === null ? [] : [['Messages/index.json', text]]);
      const { file, summary } = await buildIds(await zip(pkg));
      assert.strictEqual(file.total, 11); assert.strictEqual(summary.chats.find(c => c.kind === 'dm').name, '');
    }
  },
  async 'output loads in Bivod, and a different order gives a different fingerprint'() {
    const { createBivod, fingerprint } = require('./bivod.js');
    const { file } = await buildIds(await zip(PACKAGE));
    const w = createBivod({ fetchFn: async () => ({}), sleep: async () => {}, now: () => 0, store: { get: () => null, set: () => {} }, getToken: () => null });
    assert.strictEqual(w.load(file).total, 11);
    const reordered = (await buildIds(await zip(PACKAGE), ['400000000000000002'])).file;
    assert.notStrictEqual(fingerprint(file), fingerprint(reordered), 'saved progress must not carry over to a reordered list');
  },
};

(async () => {
  let failed = 0;
  for (const [name, fn] of Object.entries(tests)) {
    try { await fn(); console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, '\n     ', e.message); }
  }
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 2) {
    try {
      const expected = JSON.parse(fs.readFileSync(args[i + 1], 'utf8'));
      const { file } = await buildIds(new Uint8Array(fs.readFileSync(args[i])), expected.firstServers || []);
      assert.strictEqual(file.total, expected.total); assert.deepStrictEqual(file.channels, expected.channels);
      console.log(`ok   ${args[i].split(/[\\/]/).pop()} matches the expected list (${file.total} ids)`);
    } catch (e) { failed++; console.log('FAIL', args[i], e.message); }
  }
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
