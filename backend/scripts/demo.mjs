// A self-contained demo of the control room: an in-memory server filled with realistic sample SOS
// around Bengaluru, for trying the dashboard or presenting it without phones. It never reads .env
// and never touches the real database.
//
//   cd dashboard && npm run build      (once, or after dashboard changes)
//   cd backend && node scripts/demo.mjs [--live]
//
// Then open http://localhost:8090 and sign in as demo@resqmesh.test / demo-password.
// --live adds a new SOS every 40 s, so the alert sound, notifications and pulsing pins can be seen.
// Port: DEMO_PORT (default 8090). For dashboard development, run Vite with
// RESQMESH_API=http://localhost:8090 npm run dev.

import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { encodePacket, Protocol, serverKeyPair, signEd25519, toBase64Url } from '../src/packet.js';
import { createService } from '../src/service.js';
import { MemoryStore } from '../src/store/memory.js';

const DEMO = { email: 'demo@resqmesh.test', password: 'demo-password' };
const port = Number(process.env.DEMO_PORT ?? 8090);
const live = process.argv.includes('--live');

const store = new MemoryStore();
await store.addOperator({ id: 'demo-op', email: DEMO.email, name: 'Demo Operator', passwordHash: await bcrypt.hash(DEMO.password, 4) });
// A fresh, throwaway server key: replies signed here are only for this demo.
const serverKeys = serverKeyPair(randomBytes(32));
let fakeNow = null; // while seeding, the server's clock is moved to when each packet "arrived"
const service = createService({ store, serverKeys, clock: () => fakeNow ?? Date.now() });
const dashboardDir = fileURLToPath(new URL('../../dashboard/dist', import.meta.url));
const app = createApp({ service, store, jwtSecret: randomBytes(16).toString('hex'), dashboardDir });

const phone = () => serverKeyPair(randomBytes(32));
const gateways = ['7C0C-69DB', 'A41E-0F92', '3B8D-C210'];
const newId = () => toBase64Url(randomBytes(Protocol.ID_SIZE));

function packet(key, type, fields, ts, hops = 0) {
  const body = { t: type, id: newId(), pk: toBase64Url(key.publicKey), ts, exp: ts + Protocol.DEFAULT_LIFETIME_MS, ...fields };
  const bytes = Buffer.from(JSON.stringify(body), 'utf8');
  return { id: body.id, envelope: toBase64Url(encodePacket({ type, ttl: 8 - hops, hops, body: bytes, signature: signEd25519(key.privateKey, bytes) })) };
}

async function upload(p, at, gateway) {
  fakeNow = at;
  await service.ingest({ packets: [p.envelope], gateway });
  fakeNow = null;
}

const MIN = 60_000;
// [category, people, lat, lon, accuracy, battery, lang, minutes ago, hops, outcome]
const SAMPLES = [
  ['FLOOD', 4, 13.0827, 77.5946, 12, 62, 'kn', 3, 3, 'new'],
  ['MEDICAL', 1, 12.9352, 77.6245, 8, 9, 'en', 7, 2, 'new'],
  ['TRAPPED', 6, 12.9719, 77.6412, 25, 34, 'hi', 18, 4, 'new'],
  ['FLOOD', 2, 13.0352, 77.5970, 15, 71, 'kn', 26, 1, 'sms'],
  ['WATER', 12, 12.9081, 77.4851, 40, 55, 'kn', 41, 2, 'progress'],
  ['FIRE', 3, 12.9767, 77.5713, 10, 80, 'en', 52, 1, 'replied'],
  ['FLOOD', 5, 13.0835, 77.5990, 18, 44, 'kn', 9, 2, 'new'],
  ['GENERAL', 1, null, null, null, 15, 'hi', 12, 3, 'new'],
  ['MEDICAL', 2, 12.9975, 77.6929, 9, 88, 'en', 95, 1, 'resolved'],
  ['FLOOD', 3, 13.0900, 77.5920, 30, 23, 'kn', 130, 2, 'safe'],
  ['TRAPPED', 2, 12.9550, 77.5300, 14, 51, 'en', 160, 3, 'false'],
  ['FIRE', 8, 13.0280, 77.5400, 11, 67, 'hi', 33, 2, 'replied'],
];

async function addSos([cat, ppl, lat, lon, acc, bat, lang, minsAgo, hops, outcome], index) {
  const sender = phone();
  const ts = Date.now() - minsAgo * MIN;
  const sos = packet(sender, 'SOS', { cat, ppl, lat, lon, acc, bat, lang, fixAge: lat == null ? null : 20, test: false }, ts, hops);
  const gw = gateways[index % gateways.length];
  await upload(sos, ts + (2 + hops * 3) * 1000, gw);
  if (index % 4 === 0) await upload(sos, ts + 40_000, gateways[(index + 1) % gateways.length]); // seen by a second gateway too
  const gwKey = phone();
  const informed = packet(gwKey, 'ACK', { ref: sos.id, kind: 'GATEWAY', up: true, sms: outcome === 'sms' ? true : null }, ts + 6_000);
  await upload(informed, ts + 7_000, gw);
  const later = (m) => ts + m * MIN;
  if (outcome === 'progress') { fakeNow = later(4); await service.setStatus(sos.id, 'IN_PROGRESS'); }
  if (outcome === 'replied' || outcome === 'resolved' || outcome === 'safe') {
    fakeNow = later(3);
    await service.respond(sos.id, { code: cat === 'FLOOD' ? 'STAY_PUT' : 'TEAM_DISPATCHED', msg: cat === 'FIRE' ? 'Fire tender from Hebbal, 12 minutes' : 'Boat in 20 minutes', by: 'Control room' }, 'demo-op');
  }
  if (outcome === 'resolved') { fakeNow = later(40); await service.setStatus(sos.id, 'RESOLVED'); }
  if (outcome === 'false') { fakeNow = later(10); await service.setStatus(sos.id, 'FALSE_ALARM'); }
  if (outcome === 'safe') await upload(packet(sender, 'CANCEL', { ref: sos.id, reason: 'SAFE' }, later(25)), later(26), gw);
  fakeNow = null;
}

for (const [i, s] of SAMPLES.entries()) await addSos(s, i);

app.listen(port, () => {
  console.log(`ResQMesh demo control room on http://localhost:${port}/  (sign in: ${DEMO.email} / ${DEMO.password})`);
  console.log(`${SAMPLES.length} sample SOS loaded${live ? '; a new one arrives every 40 s' : ''}. Data lives in memory only.`);
});

if (live) {
  const cats = ['FLOOD', 'MEDICAL', 'TRAPPED', 'WATER', 'FIRE'];
  let n = 0;
  setInterval(() => {
    n += 1;
    const lat = 12.93 + Math.random() * 0.17;
    const lon = 77.5 + Math.random() * 0.2;
    addSos([cats[n % cats.length], 1 + (n % 5), lat, lon, 10 + (n % 20), 20 + ((n * 17) % 75), ['kn', 'en', 'hi'][n % 3], 0, 1 + (n % 4), 'new'], SAMPLES.length + n);
  }, 40_000);
}
