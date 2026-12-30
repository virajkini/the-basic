/**
 * Seeds the STAGE database with the 50 test profiles (see personas.ts).
 *
 *   npm run seed            wipe stage collections, recreate everything (photos reused if already in S3)
 *
 * Safety:
 *  - Writes only to amgeljodi_stage (assertStageDb). Prod is never opened here.
 *  - S3: only PUTs, only under profiles/u_stage_NNN/. This script never deletes anything in S3.
 *  - Kundali results are seeded for every man/woman pair with birth data, so browsing on
 *    stage never calls the paid astrology/geocoding APIs.
 */
import { HeadObjectCommand, PutObjectCommand, S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { promises as fs } from 'fs';
import path from 'path';
import { closeDb, stageDb } from '../lib/db.js';
import { env, STATE_DIR } from '../lib/env.js';
import { avatarJpeg, blurLikeLambda, compressLikeLambda } from './avatars.js';
import { PERSONAS, persona, SEEDED_CONNECTIONS, type Persona } from './personas.js';
// Pure functions shared with the server, so seeded kundali docs look exactly like real ones.
import { generateSummary, getTier } from '../../server/src/services/kundaliSummaryEngine.js';

const SEED_KEY = /^profiles\/u_stage_1\d\d\/(original|compressed|blurred)\/seed-\d\.(jpg|webp)$/;
const LAMBDA_WAIT_MS = 60_000;

const s3 = new S3Client({
  region: env.awsRegion,
  credentials: process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
    ? { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY }
    : undefined,
});

// ---------- value pools (from prod-values.json when present, else sensible defaults) ----------
interface ValuePools { [field: string]: string[] }
const DEFAULT_POOLS: ValuePools = {
  nativePlace: ['Mangalore', 'Udupi', 'Bangalore', 'Mumbai', 'Karkala', 'Kumta', 'Goa', 'Karwar'],
  gothra: ['Kaundinya', 'Bharadwaja', 'Kashyapa', 'Vatsa', 'Kaushika', 'Atri'],
  nakshatra: ['Bharani', 'Shravana', 'Pushya', 'Anuradha', 'Hasta', 'Ashwini', 'Rohini', 'Ardra'],
  kuldeva: ['Shri Mahamaya', 'Shri Shantadurga', 'Shri Mangesh', 'Shri Damodar'],
  education: ['MBA', 'B.E', 'B.Com', 'MCA', 'M.Tech', 'CA'],
  placeOfBirth: ['Mangalore', 'Udupi', 'Mumbai', 'Bangalore', 'Karwar'],
  designation: ['Software Engineer', 'Manager', 'Consultant', 'Chartered Accountant', 'Doctor'],
  workLocation: ['Bangalore', 'Mumbai', 'Pune', 'Mangalore', 'Hyderabad'],
};

async function loadPools(): Promise<ValuePools> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(STATE_DIR, 'prod-values.json'), 'utf8'));
    const pools: ValuePools = { ...DEFAULT_POOLS };
    for (const [k, v] of Object.entries(raw.values as ValuePools)) {
      if (Array.isArray(v) && v.length >= 3) pools[k] = v;
    }
    console.log('Using value lists from .state/prod-values.json');
    return pools;
  } catch {
    console.log('No .state/prod-values.json (run npm run seed:values once); using default value lists');
    return DEFAULT_POOLS;
  }
}

const pick = (arr: string[], n: number) => arr[n % arr.length];

function heightLabel(cm: number): string {
  let feet = Math.floor(cm / 30.48);
  let inches = Math.round(cm / 2.54 - feet * 12);
  if (inches === 12) { feet += 1; inches = 0; }
  return `${feet}'${inches}" (${cm} cm)`;
}

function dobFor(p: Persona): string {
  const month = String((p.index % 12) + 1).padStart(2, '0');
  const day = String((p.index * 3) % 27 + 1).padStart(2, '0');
  return `${p.birthYear}-${month}-${day}`;
}

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
const photoKey = (p: Persona, n: number, folder: 'original' | 'compressed' | 'blurred') =>
  `profiles/${p.userId}/${folder}/seed-${n}.${folder === 'compressed' ? 'webp' : 'jpg'}`;

// ---------- S3 ----------
async function exists(key: string): Promise<boolean> {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: env.bucket, Key: key }));
    return true;
  } catch (e: any) {
    if (e?.$metadata?.httpStatusCode === 404 || e?.name === 'NotFound') return false;
    throw e;
  }
}

async function put(key: string, body: Buffer, contentType: string): Promise<void> {
  if (!SEED_KEY.test(key)) throw new Error(`[safety] Refusing S3 PUT outside stage seed folders: ${key}`);
  await s3.send(new PutObjectCommand({
    Bucket: env.bucket, Key: key, Body: body, ContentType: contentType,
    CacheControl: 'public, max-age=31536000, immutable',
  }));
}

async function getBytes(key: string): Promise<Buffer> {
  const res = await s3.send(new GetObjectCommand({ Bucket: env.bucket, Key: key }));
  return Buffer.from(await res.Body!.transformToByteArray());
}

/** Upload originals (if missing); the Lambda makes compressed + blurred. Fallback: make them here. */
async function ensurePhotos(): Promise<{ uploaded: number; lambdaMade: number; fallbackMade: number }> {
  let uploaded = 0;
  const pendingDerived: Array<{ p: Persona; n: number }> = [];

  for (const p of PERSONAS) {
    for (let n = 1; n <= p.photoCount; n++) {
      const orig = photoKey(p, n, 'original');
      if (!(await exists(orig))) {
        await put(orig, await avatarJpeg(p, n), 'image/jpeg');
        uploaded++;
      }
      pendingDerived.push({ p, n });
    }
  }

  // Which derived objects are still missing? (compressed for all, blurred for photo 1 only — like the Lambda)
  const missing = async () => {
    const out: Array<{ key: string; p: Persona; n: number; kind: 'compressed' | 'blurred' }> = [];
    for (const { p, n } of pendingDerived) {
      const c = photoKey(p, n, 'compressed');
      if (!(await exists(c))) out.push({ key: c, p, n, kind: 'compressed' });
      if (n === 1) {
        const b = photoKey(p, n, 'blurred');
        if (!(await exists(b))) out.push({ key: b, p, n, kind: 'blurred' });
      }
    }
    return out;
  };

  let todo = await missing();
  const initialMissing = todo.length;
  if (todo.length && uploaded) {
    console.log(`Waiting up to ${LAMBDA_WAIT_MS / 1000}s for the image Lambda to create ${todo.length} derived images...`);
    const until = Date.now() + LAMBDA_WAIT_MS;
    while (todo.length && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 5000));
      todo = await missing();
    }
  }
  const lambdaMade = initialMissing - todo.length;

  for (const item of todo) {
    const original = await getBytes(photoKey(item.p, item.n, 'original'));
    if (item.kind === 'compressed') await put(item.key, await compressLikeLambda(original), 'image/webp');
    else await put(item.key, await blurLikeLambda(original), 'image/jpeg');
  }
  return { uploaded, lambdaMade, fallbackMade: todo.length };
}

// ---------- kundali (synthetic, no paid API) ----------
const KOOTAS: Array<[string, number]> = [
  ['dina', 3], ['gana', 4], ['yoni', 4], ['rashi', 7], ['rasyadhipati', 5],
  ['rajju', 5], ['vedha', 2], ['vashya', 2], ['mahendra', 2], ['streeDeergha', 2],
];
function syntheticDashakoot(seed: number) {
  const result: Record<string, any> = {};
  let received = 0;
  KOOTAS.forEach(([name, total], i) => {
    const got = Math.min(total, ((seed >> i) + i + seed) % (total + 1));
    received += got;
    result[name] = {
      description: `${name} compatibility`, male_koot_attribute: 'A', female_koot_attribute: 'B',
      total_points: total, received_points: got,
    };
  });
  result.total = { total_points: 36, received_points: received, minimum_required: 18 };
  return result;
}

// ---------- main ----------
async function main() {
  const pools = await loadPools();
  const db = await stageDb();
  const now = new Date();
  const today = now.toISOString().split('T')[0];

  console.log(`Wiping stage collections in ${db.databaseName} ...`);
  for (const c of ['users', 'profiles', 'connections', 'notifications', 'connection_quotas', 'kundali_matches', 'contact_messages', 'reminder_links']) {
    const r = await db.collection(c).deleteMany({});
    console.log(`  ${c}: removed ${r.deletedCount}`);
  }

  // users
  await db.collection('users').insertMany(PERSONAS.map((p) => ({
    _id: p.userId as any, phone: p.phone, authProvider: 'phone', createdAt: daysAgo(60 - p.index),
  })));

  // profiles
  await db.collection('profiles').insertMany(PERSONAS.map((p) => {
    const keys = Array.from({ length: p.photoCount }, (_, i) => photoKey(p, i + 1, 'original'));
    const full = p.completeness === 'full';
    const base: Record<string, any> = {
      _id: p.userId,
      creatingFor: p.index % 7 === 0 ? (p.gender === 'F' ? 'daughter' : 'son') : 'self',
      firstName: p.firstName,
      lastName: p.lastName,
      name: `${p.firstName} ${p.lastName}`,
      dob: dobFor(p),
      gender: p.gender,
      nativePlace: pick(pools.nativePlace, p.index),
      height: heightLabel(p.heightCm),
      heightCm: p.heightCm,
      workingStatus: full ? (p.index % 5 === 0 ? 'self-employed' : 'employed') : 'not-working',
      photoKeys: keys,
      primaryPhotoKey: keys[0] ?? null,
      favoriteUserIds: [],
      verificationStatus: p.verificationStatus,
      verified: p.verificationStatus === 'verified',
      subscribed: true,
      lastActive: daysAgo((p.index * 5) % 30),
      base_score: ((p.index * 37) % 100) / 100,
      score_computed_at: now,
      createdAt: daysAgo(60 - p.index),
      updatedAt: daysAgo((p.index * 3) % 20),
    };
    if (full) {
      Object.assign(base, {
        company: `Stage Test Co ${p.index}`,
        designation: pick(pools.designation, p.index),
        workLocation: pick(pools.workLocation, p.index),
        salaryRange: ['5-15L', '15-30L', '30-50L', '<5L', '>50L'][p.index % 5],
        education: pick(pools.education, p.index),
        aboutMe: `Stage test profile ${p.index}. Family-oriented, enjoys music and travel.`,
        foodPreference: ['pure_veg', 'non_veg', 'eggetarian'][p.index % 3],
        gothra: pick(pools.gothra, p.index),
        nakshatra: pick(pools.nakshatra, p.index),
        kuldeva: pick(pools.kuldeva, p.index),
      });
    }
    if (p.birthData) {
      Object.assign(base, {
        placeOfBirth: pick(pools.placeOfBirth, p.index),
        birthTiming: `${String(5 + (p.index % 14)).padStart(2, '0')}:${String((p.index * 7) % 60).padStart(2, '0')}`,
      });
    }
    return base;
  }));

  // quotas (defaults: 2/day, 100 total). conn.quotaLimited is already at today's limit.
  await db.collection('connection_quotas').insertMany(PERSONAS.map((p) => ({
    _id: p.userId as any,
    dailyCount: p.role === 'conn.quotaLimited' ? 2 : 0,
    dailyResetDate: today,
    dailyLimit: 2,
    totalAvailable: 100,
    totalUsed: p.role === 'conn.quotaLimited' ? 2 : 0,
    createdAt: now,
    updatedAt: now,
  })));

  // connections + matching notifications
  for (const [fromRole, toRole, status] of SEEDED_CONNECTIONS) {
    const from = persona(fromRole), to = persona(toRole);
    const created = daysAgo(3);
    const res = await db.collection('connections').insertOne({
      fromUserId: from.userId, toUserId: to.userId, status, createdAt: created, updatedAt: daysAgo(1),
    });
    const refId = res.insertedId.toString();
    await db.collection('notifications').insertOne({
      userId: to.userId, type: 'REQUEST_RECEIVED', refId, actorUserId: from.userId,
      actorName: from.firstName, read: status !== 'PENDING', createdAt: created,
    });
    if (status === 'ACCEPTED') {
      await db.collection('notifications').insertOne({
        userId: from.userId, type: 'REQUEST_ACCEPTED', refId, actorUserId: to.userId,
        actorName: to.firstName, read: false, createdAt: daysAgo(1),
      });
    }
  }

  // kundali cache for every M/F pair where both have birth data
  const men = PERSONAS.filter((p) => p.gender === 'M' && p.birthData);
  const women = PERSONAS.filter((p) => p.gender === 'F' && p.birthData);
  const kundaliDocs = [];
  for (const m of men) {
    for (const f of women) {
      const dk = syntheticDashakoot(m.index * 31 + f.index * 17);
      const received = dk.total.received_points;
      const [userAId, userBId] = [m.userId, f.userId].sort();
      kundaliDocs.push({
        userAId, userBId, maleUserId: m.userId, femaleUserId: f.userId,
        dashakootResult: dk, tier: getTier(received), receivedPoints: received, totalPoints: 36,
        summary: generateSummary(dk as any), createdAt: now,
      });
    }
  }
  await db.collection('kundali_matches').insertMany(kundaliDocs);

  console.log(`Seeded ${PERSONAS.length} users/profiles, ${SEEDED_CONNECTIONS.length} connections, ${kundaliDocs.length} kundali results.`);

  // --db-only: used between browser runs; photos are already in S3 and never change.
  const photos = process.argv.includes('--db-only')
    ? { uploaded: 0, lambdaMade: 0, fallbackMade: 0 }
    : await ensurePhotos();
  console.log(`Photos: ${photos.uploaded} originals uploaded; ${photos.fallbackMade} derived images had to be made locally (the rest came from the Lambda).`);

  await fs.mkdir(STATE_DIR, { recursive: true });
  await fs.writeFile(path.join(STATE_DIR, 'last-seed.json'), JSON.stringify({ at: now.toISOString(), photos }, null, 2));
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => closeDb());
