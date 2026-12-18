/**
 * The 50 stage profiles (25 men, 25 women). Deterministic: same ids, phones and roles
 * on every seed, so tests can address them by role.
 *
 * - userId  u_stage_101 … u_stage_150  (never collides with prod u_<hex> ids; 001–015 hold
 *           leftovers from an older seed and are deliberately not reused)
 * - phone   919000000001 … 919000000050 (stage accepts OTP 1111, no SMS is sent)
 *
 * Each spec file owns its personas, so specs can run in parallel without touching
 * each other's data. Background profiles only fill Discover and are never mutated.
 *
 * S3 rule: the server shows photos/PDFs by listing S3 folders, and nothing is ever deleted
 * from S3. So tests must NEVER upload or delete photos/PDFs for these personas; such tests
 * register a fresh user (u_stg_...) instead. Only seed-stage.ts writes these folders.
 */
import type { VerificationStatus } from '../lib/db.js';

export type Gender = 'M' | 'F';
export type Completeness = 'full' | 'sparse';

export interface Persona {
  index: number;
  userId: string;
  phone: string;
  gender: Gender;
  firstName: string;
  lastName: string;
  verificationStatus: VerificationStatus;
  completeness: Completeness;
  photoCount: number;
  birthYear: number;
  heightCm: number;
  /** placeOfBirth + birthTiming + dob present (needed for kundali). */
  birthData: boolean;
  role: string;
}

type Row = [
  role: string, gender: Gender, firstName: string, lastName: string,
  status: VerificationStatus, completeness: Completeness, photos: number,
  birthYear: number, heightCm: number, birthData: boolean,
];

// Order matters: index 1..50 → u_stage_101..150.
const ROWS: Row[] = [
  // ---- Men (1–25) ----
  ['conn.sender',        'M', 'Aditya',   'Kamath',    'verified', 'full',   3, 1994, 175, true],
  ['conn.canceller',     'M', 'Rohan',    'Shenoy',    'verified', 'full',   2, 1995, 178, true],
  ['conn.quotaLimited',  'M', 'Pranav',   'Pai',       'verified', 'sparse', 1, 1993, 172, false],
  ['discover.viewerM',   'M', 'Suhas',    'Mallya',    'verified', 'full',   3, 1994, 176, true],
  ['view.verifiedM',     'M', 'Kiran',    'Prabhu',    'verified', 'full',   2, 1992, 180, true],
  ['view.unverifiedM',   'M', 'Nikhil',   'Bhat',      'pending',  'full',   2, 1996, 170, true],
  ['fav.userM',          'M', 'Varun',    'Nayak',     'verified', 'sparse', 1, 1995, 174, false],
  ['kundali.verifiedM',  'M', 'Gautam',   'Kini',      'verified', 'full',   2, 1993, 177, true],
  ['kundali.unverifiedM','M', 'Mahesh',   'Shanbhag',  'pending',  'full',   1, 1994, 171, true],
  ['pdf.verifiedM',      'M', 'Sandeep',  'Baliga',    'verified', 'full',   4, 1991, 182, true],
  ['pdf.unverifiedM',    'M', 'Ajay',     'Hegde',     'pending',  'sparse', 1, 1997, 168, false],
  ['notif.userM',        'M', 'Deepak',   'Kudva',     'verified', 'full',   2, 1992, 173, true],
  ['verify.flipM',       'M', 'Harish',   'Mallya',    'pending',  'full',   3, 1995, 175, true],
  ['edit.userM',         'M', 'Rakesh',   'Pai',       'verified', 'full',   2, 1993, 179, true],
  ['delete.userM',       'M', 'Sunil',    'Rao',       'verified', 'sparse', 1, 1990, 170, false],
  ['deactivated.invalidM','M','Vinay',    'Kamath',    'invalid',  'sparse', 1, 1994, 172, false],
  ['sec.a',              'M', 'Anand',    'Shenoy',    'verified', 'full',   2, 1993, 176, true],
  ['sec.c',              'M', 'Prakash',  'Bhandarkar','pending',  'full',   2, 1995, 174, true],
  ['android.userA',      'M', 'Ganesh',   'Nayak',     'verified', 'full',   3, 1994, 178, true],
  ['android.unverifiedM','M', 'Manoj',    'Kini',      'pending',  'full',   2, 1996, 171, true],
  ['tabs.viewerM',       'M', 'Shreyas',  'Prabhu',    'verified', 'full',   2, 1995, 175, true],
  ['bg.m1',              'M', 'Vivek',    'Acharya',   'verified', 'full',   5, 1988, 185, true],
  ['bg.m2',              'M', 'Akash',    'Kamath',    'verified', 'sparse', 1, 2000, 165, false],
  ['bg.m3',              'M', 'Rahul',    'Shanbhag',  'pending',  'full',   4, 1990, 183, true],
  ['bg.m4',              'M', 'Sachin',   'Baliga',    'verified', 'full',   2, 1998, 169, true],
  // ---- Women (26–50) ----
  ['conn.receiver',      'F', 'Kavya',    'Pai',       'verified', 'full',   3, 1997, 163, true],
  ['conn.rejecter',      'F', 'Sneha',    'Kamath',    'verified', 'full',   2, 1998, 160, true],
  ['conn.cancelTarget',  'F', 'Pooja',    'Shenoy',    'verified', 'sparse', 1, 1996, 158, false],
  ['discover.viewerF',   'F', 'Ananya',   'Prabhu',    'verified', 'full',   3, 1997, 162, true],
  ['kundali.targetF',    'F', 'Divya',    'Mallya',    'verified', 'full',   2, 1996, 160, true],
  ['kundali.noBirthF',   'F', 'Shruti',   'Bhat',      'verified', 'sparse', 1, 1998, 157, false],
  ['sec.b',              'F', 'Meghana',  'Nayak',     'verified', 'full',   2, 1997, 164, true],
  ['android.userB',      'F', 'Rashmi',   'Kini',      'verified', 'full',   3, 1996, 161, true],
  ['deactivated.notGsbF','F', 'Swathi',   'Hegde',     'not_gsb',  'sparse', 1, 1995, 159, false],
  ['deactivated.marriedF','F','Deepa',    'Rao',       'got_married','sparse',1, 1994, 163, false],
  ['verify.unflipF',     'F', 'Nayana',   'Kudva',     'verified', 'full',   3, 1997, 162, true],
  ['photos.userF',       'F', 'Akshata',  'Baliga',    'verified', 'full',   4, 1998, 160, true],
  ['nophotos.legacyF',   'F', 'Vidya',    'Shanbhag',  'verified', 'sparse', 0, 1995, 165, false],
  ['view.targetF',       'F', 'Sahana',   'Pai',       'verified', 'full',   5, 1996, 166, true],
  ['bg.f1',              'F', 'Bhavya',   'Kamath',    'verified', 'full',   2, 1999, 155, true],
  ['bg.f2',              'F', 'Chaitra',  'Prabhu',    'pending',  'sparse', 1, 2001, 152, false],
  ['bg.f3',              'F', 'Harini',   'Acharya',   'verified', 'full',   4, 1990, 170, true],
  ['bg.f4',              'F', 'Ishwarya', 'Nayak',     'verified', 'full',   2, 1993, 167, true],
  ['bg.f5',              'F', 'Jyothi',   'Shenoy',    'verified', 'sparse', 1, 1995, 158, false],
  ['bg.f6',              'F', 'Keerthi',  'Bhat',      'verified', 'full',   3, 1998, 161, true],
  ['bg.f7',              'F', 'Lavanya',  'Kini',      'pending',  'full',   2, 1997, 164, true],
  ['bg.f8',              'F', 'Madhura',  'Hegde',     'verified', 'full',   2, 1994, 159, true],
  ['bg.f9',              'F', 'Nisha',    'Rao',       'verified', 'sparse', 1, 2000, 156, false],
  ['bg.f10',             'F', 'Prajna',   'Mallya',    'verified', 'full',   3, 1992, 168, true],
  ['bg.f11',             'F', 'Ramya',    'Kudva',     'verified', 'full',   2, 1996, 162, true],
];

export const PERSONAS: Persona[] = ROWS.map((r, i) => {
  const index = i + 1;
  const [role, gender, firstName, lastName, verificationStatus, completeness, photoCount, birthYear, heightCm, birthData] = r;
  return {
    index,
    userId: `u_stage_${100 + index}`,
    phone: `9190000000${String(index).padStart(2, '0')}`,
    gender, firstName, lastName, verificationStatus, completeness, photoCount, birthYear, heightCm, birthData, role,
  };
});

if (PERSONAS.length !== 50) throw new Error(`Expected 50 personas, got ${PERSONAS.length}`);

const byRole = new Map(PERSONAS.map((p) => [p.role, p]));

/** Look up a persona by role, e.g. persona('conn.sender'). Throws on typos. */
export function persona(role: string): Persona {
  const p = byRole.get(role);
  if (!p) throw new Error(`Unknown persona role "${role}"`);
  return p;
}

export const fullName = (p: Persona) => `${p.firstName} ${p.lastName}`;

/**
 * Pre-seeded connections, so connection screens have data from the start.
 * [fromRole, toRole, status]
 */
export const SEEDED_CONNECTIONS: Array<[string, string, 'PENDING' | 'ACCEPTED' | 'REJECTED']> = [
  // tabs.viewerM sees one row in every tab
  ['tabs.viewerM', 'bg.f1', 'PENDING'],    // his "Pending" (sent, awaiting)
  ['bg.f3', 'tabs.viewerM', 'PENDING'],    // his "Incoming"
  ['tabs.viewerM', 'bg.f4', 'ACCEPTED'],   // his "Unlocked"
  ['tabs.viewerM', 'bg.f5', 'REJECTED'],   // rejected: must not appear as active
  // notifications user has an incoming request and an accepted match
  ['bg.f6', 'notif.userM', 'PENDING'],
  ['notif.userM', 'bg.f8', 'ACCEPTED'],
  // android users: a match, an incoming and an outgoing request
  ['android.userA', 'bg.f10', 'ACCEPTED'],
  ['bg.f11', 'android.userA', 'PENDING'],
  ['bg.m1', 'android.userB', 'PENDING'],
  ['bg.f7', 'android.unverifiedM', 'PENDING'], // unverified user has a row (photo must be blurred)
  // security: sec.a and sec.b are connected; sec.c is not connected to anyone
  ['sec.a', 'sec.b', 'ACCEPTED'],
  // background noise
  ['bg.m1', 'bg.f6', 'ACCEPTED'],
  ['bg.m4', 'bg.f8', 'PENDING'],
];
