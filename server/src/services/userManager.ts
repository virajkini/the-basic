import { getDatabase } from '../db/mongodb.js';
import { User } from '../models/user.js';
import { IS_STAGE } from '../config/appEnv.js';

function generateUserId(): string {
  // 8 hex chars = 4 billion possibilities, negligible collision risk
  const hex = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  // Stage users get a distinct prefix so they can never share an S3 folder with a
  // prod user (stage and prod share the bucket; see config/stageS3Guard.ts).
  return IS_STAGE ? `u_stg_${hex}` : `u_${hex}`;
}

/**
 * Create a new user
 * @param phone - Phone number (must be unique)
 * @returns Created user object
 */
export async function createUser(phone: string): Promise<User> {
  const db = await getDatabase();
  const collection = db.collection<User>('users');

  for (let attempt = 0; attempt < 3; attempt++) {
    const user: User = {
      _id: generateUserId(),
      phone: phone,
      authProvider: 'phone',
      createdAt: new Date()
    };
    try {
      await collection.insertOne(user as any);
      return user;
    } catch (error: any) {
      if (error.code === 11000) {
        const isIdConflict = error.keyPattern && '_id' in error.keyPattern;
        if (isIdConflict && attempt < 2) continue;
        throw new Error('Phone number already exists');
      }
      throw error;
    }
  }
  throw new Error('Failed to generate unique user ID');
}

export async function createUserWithEmail(email: string): Promise<User> {
  const db = await getDatabase();
  const collection = db.collection<User>('users');

  // Retry up to 3 times in case of _id collision (extremely rare with 4B space)
  for (let attempt = 0; attempt < 3; attempt++) {
    const user: User = {
      _id: generateUserId(),
      email: email.toLowerCase(),
      authProvider: 'google',
      createdAt: new Date()
    };

    try {
      await collection.insertOne(user as any);
      return user;
    } catch (error: any) {
      if (error.code === 11000) {
        const isIdConflict = error.keyPattern && '_id' in error.keyPattern;
        if (isIdConflict && attempt < 2) continue; // retry with new ID
        throw new Error('Email already exists');
      }
      throw error;
    }
  }
  throw new Error('Failed to generate unique user ID');
}

export async function findUserByEmail(email: string): Promise<User | null> {
  const db = await getDatabase();
  const collection = db.collection<User>('users');
  return collection.findOne({ email: email.toLowerCase() });
}

export async function deleteUser(userId: string): Promise<boolean> {
  const db = await getDatabase();
  const collection = db.collection<User>('users');
  const result = await collection.deleteOne({ _id: userId as any });
  return result.deletedCount === 1;
}

export async function linkPhoneToUser(userId: string, phone: string): Promise<boolean> {
  const db = await getDatabase();
  const collection = db.collection<User>('users');
  const result = await collection.updateOne(
    { _id: userId as any, phone: { $exists: false } },
    { $set: { phone } }
  );
  return result.modifiedCount === 1;
}

export async function linkEmailToUser(userId: string, email: string): Promise<boolean> {
  const db = await getDatabase();
  const collection = db.collection<User>('users');
  const result = await collection.updateOne(
    { _id: userId as any, email: { $exists: false } },
    { $set: { email: email.toLowerCase() } }
  );
  return result.modifiedCount === 1;
}

/**
 * Find a user by phone number
 * @param phone - Phone number to search for
 * @returns User object or null if not found
 */
export async function findUserByPhone(phone: string): Promise<User | null> {
  const db = await getDatabase();
  const collection = db.collection<User>('users');
  
  const user = await collection.findOne({ phone: phone });
  return user;
}

/**
 * Find a user by ID
 * @param userId - User ID to search for
 * @returns User object or null if not found
 */
export async function findUserById(userId: string): Promise<User | null> {
  const db = await getDatabase();
  const collection = db.collection<User>('users');
  
  const user = await collection.findOne({ _id: userId });
  return user;
}

/**
 * Turn WhatsApp updates off (optedOut=true) or back on.
 * @returns true when the setting actually changed (so a repeated STOP doesn't send a second reply)
 */
export async function setWhatsAppOptOut(
  userId: string,
  optedOut: boolean,
  source: 'whatsapp' | 'settings'
): Promise<boolean> {
  const db = await getDatabase();
  const collection = db.collection<User>('users');
  const result = optedOut
    ? await collection.updateOne(
        { _id: userId as any, 'whatsapp.optedOut': { $ne: true } },
        { $set: { 'whatsapp.optedOut': true, 'whatsapp.optedOutAt': new Date(), 'whatsapp.optOutSource': source } }
      )
    : await collection.updateOne(
        { _id: userId as any, 'whatsapp.optedOut': true },
        { $set: { 'whatsapp.optedOut': false }, $unset: { 'whatsapp.optedOutAt': '', 'whatsapp.optOutSource': '' } }
      );
  return result.modifiedCount === 1;
}

/** Record whether Meta can deliver WhatsApp messages to this user's number. */
export async function setWhatsAppUnreachable(userId: string, unreachable: boolean): Promise<void> {
  const db = await getDatabase();
  const collection = db.collection<User>('users');
  if (unreachable) {
    await collection.updateOne(
      { _id: userId as any },
      { $set: { 'whatsapp.unreachable': true, 'whatsapp.unreachableAt': new Date() } }
    );
  } else {
    await collection.updateOne(
      { _id: userId as any, 'whatsapp.unreachable': true },
      { $set: { 'whatsapp.unreachable': false }, $unset: { 'whatsapp.unreachableAt': '' } }
    );
  }
}
