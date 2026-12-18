/**
 * Fresh, throwaway stage users for tests that upload/delete photos or PDFs, register,
 * or delete an account. Each gets a NEW S3 folder (profiles/u_stg_xxxxxxxx/), so the 50
 * seeded profiles' folders are never touched and nothing has to be deleted between runs.
 *
 * Users are marked { createdByTests: true, testRunAt } so they can be cleaned up later.
 */
import { randomBytes } from 'crypto';
import sharp from 'sharp';
import { mintToken } from './auth.js';
import { stageDb, setVerification, type VerificationStatus } from './db.js';
import { env } from './env.js';
import type { Gender } from '../setup/personas.js';

export interface FreshUser {
  userId: string;
  phone: string;
  gender: Gender;
  firstName: string;
  lastName: string;
  /** Login token. Account state (verified, gender, ...) is read from the DB, so one token stays valid across changes. */
  token: (claims?: { verified?: boolean }) => string;
}

export interface FreshOptions {
  gender?: Gender;
  /** Create the profile through the real API (POST /profiles). Default true. */
  withProfile?: boolean;
  /** Upload this many photos through the real presign → S3 PUT flow. Default 1 (0 if no profile). */
  photos?: number;
  status?: VerificationStatus;
  birthData?: boolean;
  firstName?: string;
}

export function randomTestPhone(): string {
  // 91 + 900 + 7 random digits → 12 digits, never one of the seeded 91900000000NN numbers.
  const n = 1_000_000 + Math.floor(Math.random() * 8_999_999);
  return `91900${n}`;
}

async function jpeg(label: string): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="750">
    <rect width="600" height="750" fill="#c7d2fe"/>
    <text x="300" y="390" font-size="48" font-family="Arial" text-anchor="middle" fill="#312e81">${label}</text></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer();
}

async function api(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${env.apiUrl}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Cookie: `accessToken=${token}`, ...(init.headers ?? {}) },
  });
}

/** Upload n photos for a user the same way the app does; returns the S3 keys. */
export async function uploadPhotos(token: string, n: number, label = 'TEST'): Promise<string[]> {
  if (n <= 0) return [];
  const types = Array(n).fill('jpeg').join(',');
  const pre = await api(`/files/presign?count=${n}&types=${types}`, token);
  if (!pre.ok) throw new Error(`presign failed: ${pre.status} ${await pre.text()}`);
  const { urls } = (await pre.json()) as { urls: Array<{ url: string; key: string }> };
  const keys: string[] = [];
  for (const [i, { url, key }] of urls.entries()) {
    const put = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(await jpeg(`${label} ${i + 1}`)),
      headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable' },
    });
    if (!put.ok) throw new Error(`S3 upload failed: ${put.status}`);
    keys.push(key);
  }
  return keys;
}

export async function createFreshUser(opts: FreshOptions = {}): Promise<FreshUser> {
  const db = await stageDb();
  const userId = `u_stg_${randomBytes(4).toString('hex')}`;
  const phone = randomTestPhone();
  const gender = opts.gender ?? 'M';
  const firstName = opts.firstName ?? (gender === 'M' ? 'Testmale' : 'Testfemale');
  const lastName = `Run${Date.now().toString(36).slice(-4)}`;

  await db.collection('users').insertOne({
    _id: userId as any, phone, authProvider: 'phone', createdAt: new Date(),
    createdByTests: true, testRunAt: new Date(),
  });

  let verified = false;
  const token = (claims?: { verified?: boolean }) =>
    mintToken({ userId, phone, gender, verified: claims?.verified ?? verified, subscribed: false });

  if (opts.withProfile !== false) {
    const res = await api('/profiles', token(), {
      method: 'POST',
      body: JSON.stringify({
        userId, creatingFor: 'self', firstName, lastName,
        dob: gender === 'M' ? '1994-05-10' : '1997-08-21', gender,
        nativePlace: 'Udupi', height: gender === 'M' ? `5'9" (175 cm)` : `5'4" (163 cm)`,
        workingStatus: 'employed',
        ...(opts.birthData ? { placeOfBirth: 'Udupi', birthTiming: '07:30' } : {}),
      }),
    });
    if (res.status !== 201) throw new Error(`create profile failed: ${res.status} ${await res.text()}`);

    const photos = opts.photos ?? 1;
    if (photos > 0) {
      const keys = await uploadPhotos(token(), photos, firstName);
      const upd = await api(`/profiles/${userId}`, token(), {
        method: 'PUT',
        body: JSON.stringify({ userId, photoKeys: keys, primaryPhotoKey: keys[0] }),
      });
      if (!upd.ok) throw new Error(`save photoKeys failed: ${upd.status} ${await upd.text()}`);
    }
    await db.collection('profiles').updateOne({ _id: userId as any }, { $set: { createdByTests: true } });
    if (opts.status) {
      await setVerification(userId, opts.status);
      verified = opts.status === 'verified';
    }
  }

  return { userId, phone, gender, firstName, lastName, token };
}
