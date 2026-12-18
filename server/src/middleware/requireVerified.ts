import { Request, Response, NextFunction } from 'express';

/**
 * Allow only verified users. Use after authenticateToken.
 *
 * `req.user.verified` is read from the DB on every request (middleware/auth.ts), so this
 * also blocks switched-off users: the statuses not_gsb / got_married / invalid all set
 * verified=false (models/profile.ts → verificationFields).
 *
 * Access policy for unverified users:
 *  - Verified only (this middleware): send / accept / reject connection requests,
 *    kundali match, create bio-data PDF.
 *  - Allowed, reduced response: discover, profile view and photos (blurred), contact
 *    phone hidden.
 *  - Always allowed: own account, own profile and photos, notifications, connection
 *    list / status / delete, own bio-data list / delete.
 * tests/security/routes.ts marks the verified-only routes; a security test checks each one.
 */
export const requireVerified = (req: Request, res: Response, next: NextFunction) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  if (!req.user.verified) {
    return res.status(403).json({
      success: false,
      error: 'UNVERIFIED',
      message: 'This is available for verified profiles only.',
    });
  }
  next();
};
