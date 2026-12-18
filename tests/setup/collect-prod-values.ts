/**
 * READ-ONLY: collects typical field values from prod so the 50 stage profiles look real.
 *
 * Reads only value lists (native place, gothra, nakshatra, kuldeva, education, place of
 * birth, designation, work location) and age/height ranges. Never reads names, phones,
 * emails, photos or ids. Uses only aggregate queries; performs no writes.
 *
 * Output: tests/.state/prod-values.json (git-ignored). Run once: npm run seed:values
 */
import { MongoClient } from 'mongodb';
import { promises as fs } from 'fs';
import path from 'path';
import { env, PROD_DB_NAME, STATE_DIR } from '../lib/env.js';

const VALUE_FIELDS = [
  'nativePlace', 'gothra', 'nakshatra', 'kuldeva', 'education',
  'placeOfBirth', 'designation', 'workLocation',
] as const;

async function main() {
  const client = new MongoClient(env.mongoUri, { readPreference: 'secondaryPreferred' });
  await client.connect();
  try {
    const profiles = client.db(PROD_DB_NAME).collection('profiles');
    const values: Record<string, string[]> = {};

    for (const field of VALUE_FIELDS) {
      const rows = await profiles.aggregate<{ _id: string; n: number }>([
        { $match: { [field]: { $type: 'string', $ne: '' } } },
        { $group: { _id: { $trim: { input: `$${field}` } }, n: { $sum: 1 } } },
        { $match: { n: { $gte: 2 } } }, // only values used by 2+ profiles: common, not identifying
        { $sort: { n: -1 } },
        { $limit: 40 },
      ]).toArray();
      values[field] = rows.map((r) => r._id).filter(Boolean);
    }

    const [ranges] = await profiles.aggregate<Record<string, number>>([
      { $match: { heightCm: { $type: 'number' } } },
      { $group: {
        _id: null,
        heightMinM: { $min: { $cond: [{ $eq: ['$gender', 'M'] }, '$heightCm', null] } },
        heightMaxM: { $max: { $cond: [{ $eq: ['$gender', 'M'] }, '$heightCm', null] } },
        heightMinF: { $min: { $cond: [{ $eq: ['$gender', 'F'] }, '$heightCm', null] } },
        heightMaxF: { $max: { $cond: [{ $eq: ['$gender', 'F'] }, '$heightCm', null] } },
      } },
    ]).toArray();

    const dobs = await profiles.aggregate<{ _id: string; n: number }>([
      { $match: { dob: { $type: 'string' } } },
      { $group: { _id: { $substr: ['$dob', 0, 4] }, n: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]).toArray();

    const out = {
      collectedAt: new Date().toISOString(),
      values,
      heightRanges: ranges ?? null,
      birthYears: dobs.map((d) => d._id).filter((y) => /^\d{4}$/.test(y)),
    };
    await fs.mkdir(STATE_DIR, { recursive: true });
    const file = path.join(STATE_DIR, 'prod-values.json');
    await fs.writeFile(file, JSON.stringify(out, null, 2));
    console.log(`Wrote ${file}`);
    for (const [k, v] of Object.entries(values)) console.log(`  ${k}: ${v.length} values`);
  } finally {
    await client.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
