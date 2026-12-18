/**
 * Illustrated avatars, generated locally (no real faces, no external service).
 * Deterministic per persona + photo number, so re-seeding produces identical files.
 *
 * Do not change the design once uploaded: photos are served with a 1-year immutable cache, so
 * overwriting a key keeps showing the old image, and new file names would sit next to the old
 * ones (the server lists the whole folder, and nothing is ever deleted). The "XY · 1 / STAGE TEST
 * PROFILE" text near the bottom is part of the image; the app's name overlay covers it.
 */
import sharp from 'sharp';
import type { Persona } from './personas.js';

const PALETTES = [
  ['#FDE2E4', '#E2ECE9'], ['#E0F2FE', '#FEF3C7'], ['#EDE9FE', '#DCFCE7'],
  ['#FCE7F3', '#E0E7FF'], ['#FFEDD5', '#CFFAFE'], ['#F1F5F9', '#FAE8FF'],
];
const SKIN = ['#8D5524', '#A8683A', '#C68642', '#B07548', '#9C6B43'];
const HAIR = ['#1F1B17', '#2B2118', '#3B2A20', '#151313'];
const SHIRT = ['#7C3AED', '#0EA5E9', '#16A34A', '#DB2777', '#EA580C', '#475569'];

function pick<T>(arr: T[], seed: number): T {
  return arr[Math.abs(seed) % arr.length];
}

function svgFor(p: Persona, photoNo: number): string {
  const seed = p.index * 7 + photoNo * 13;
  const [bgA, bgB] = pick(PALETTES, seed);
  const skin = pick(SKIN, p.index);
  const hair = pick(HAIR, p.index + 1);
  const shirt = pick(SHIRT, seed + 3);
  const initials = `${p.firstName[0]}${p.lastName[0]}`;
  // Women: long hair behind shoulders + bindi; men: short hair.
  const hairBack = p.gender === 'F'
    ? `<path d="M230 330 Q240 170 400 160 Q560 170 570 330 L590 640 Q400 690 210 640 Z" fill="${hair}"/>`
    : '';
  const hairTop = p.gender === 'F'
    ? `<path d="M265 330 Q270 205 400 200 Q530 205 535 330 Q470 250 400 255 Q330 250 265 330 Z" fill="${hair}"/>`
    : `<path d="M270 320 Q270 200 400 195 Q530 200 530 320 Q505 255 400 250 Q295 255 270 320 Z" fill="${hair}"/>`;
  const bindi = p.gender === 'F' ? `<circle cx="400" cy="300" r="7" fill="#DC2626"/>` : '';
  // Vary pose slightly per photo so a profile's photos are distinguishable.
  const tilt = (photoNo - 1) * 4 - 6;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000" viewBox="0 0 800 1000">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${bgA}"/><stop offset="1" stop-color="${bgB}"/></linearGradient></defs>
  <rect width="800" height="1000" fill="url(#g)"/>
  <g transform="rotate(${tilt} 400 500)">
    ${hairBack}
    <path d="M150 1000 Q160 700 400 680 Q640 700 650 1000 Z" fill="${shirt}"/>
    <rect x="355" y="560" width="90" height="140" rx="40" fill="${skin}"/>
    <ellipse cx="400" cy="380" rx="135" ry="165" fill="${skin}"/>
    ${hairTop}
    <ellipse cx="350" cy="380" rx="14" ry="10" fill="#1F2937"/>
    <ellipse cx="450" cy="380" rx="14" ry="10" fill="#1F2937"/>
    <path d="M355 470 Q400 505 445 470" stroke="#5B2C1A" stroke-width="9" fill="none" stroke-linecap="round"/>
    ${bindi}
  </g>
  <text x="400" y="905" font-family="Helvetica, Arial, sans-serif" font-size="64" font-weight="700"
        text-anchor="middle" fill="#ffffff" opacity="0.95">${initials} · ${photoNo}</text>
  <text x="400" y="960" font-family="Helvetica, Arial, sans-serif" font-size="26"
        text-anchor="middle" fill="#ffffff" opacity="0.8">STAGE TEST PROFILE</text>
</svg>`;
}

/** JPEG bytes for persona photo N (1-based). */
export async function avatarJpeg(p: Persona, photoNo: number): Promise<Buffer> {
  return sharp(Buffer.from(svgFor(p, photoNo))).jpeg({ quality: 85 }).toBuffer();
}

/** Same processing as server/lambda/image-blur-handler (fallback if the Lambda does not run). */
export async function compressLikeLambda(buf: Buffer): Promise<Buffer> {
  return sharp(buf).resize(800, null, { withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
}
export async function blurLikeLambda(buf: Buffer): Promise<Buffer> {
  return sharp(buf).blur(12).toBuffer();
}
