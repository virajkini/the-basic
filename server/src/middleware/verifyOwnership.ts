import { Request, Response, NextFunction } from 'express';

/**
 * Middleware to verify that the authenticated user owns the requested resource
 * req.user is attached by the auth middleware; this ensures it is present
 */
export const verifyUserOwnership = (req: Request, res: Response, next: NextFunction) => {
  // Check if user is authenticated and userId is present
  if (!req.user?.userId) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  next();
};

/**
 * Middleware to verify the requested userId matches the authenticated user's ID
 * Uses req.user (resolved by the auth middleware)
 */
export const verifyUserIdMatch = (req: Request, res: Response, next: NextFunction) => {
  const requestedUserId = req.params.userId || req.body.userId;
  const authenticatedUserId = req.user?.userId;

  if (!authenticatedUserId) {
    return res.status(401).json({ error: 'User authentication required' });
  }

  if (requestedUserId && requestedUserId !== authenticatedUserId) {
    return res.status(403).json({ error: 'Access denied: You can only access your own data' });
  }

  next();
};

/**
 * Middleware to verify the requested phone matches the authenticated user's phone
 * Uses req.user (resolved by the auth middleware)
 */
export const verifyPhoneMatch = (req: Request, res: Response, next: NextFunction) => {
  const requestedPhone = req.params.phone;
  const authenticatedUserPhone = req.user?.phone;

  if (!authenticatedUserPhone) {
    return res.status(401).json({ error: 'User authentication required' });
  }

  if (requestedPhone && requestedPhone !== authenticatedUserPhone) {
    return res.status(403).json({ error: 'Access denied: You can only access your own data' });
  }

  next();
};

