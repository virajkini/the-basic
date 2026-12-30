import express from 'express';
import { findUserByPhone, findUserById, setWhatsAppOptOut } from '../services/userManager.js';
import { authenticateToken } from '../middleware/auth.js';
import { verifyUserOwnership, verifyUserIdMatch, verifyPhoneMatch } from '../middleware/verifyOwnership.js';
import { deleteAllUserConnections } from '../services/connectionManager.js';
import { deleteProfile } from '../services/profileManager.js';
import { deleteAllUserNotifications } from '../services/notificationManager.js';
import { deleteAllUserFiles } from '../services/fileManager.js';

const router = express.Router();

/**
 * GET /api/users/me/whatsapp
 * The caller's WhatsApp update setting (Settings page).
 */
router.get('/me/whatsapp', authenticateToken, async (req, res) => {
  try {
    const user = await findUserById(req.user!.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.status(200).json({
      enabled: user.whatsapp?.optedOut !== true,
      hasPhone: Boolean(user.phone),
      unreachable: user.whatsapp?.unreachable === true,
    });
  } catch (error) {
    console.error('Error reading WhatsApp setting:', error);
    res.status(500).json({ error: 'Failed to read WhatsApp setting' });
  }
});

/**
 * PUT /api/users/me/whatsapp
 * Body: { enabled: boolean }. Turns WhatsApp updates on or off for the caller.
 */
router.put('/me/whatsapp', authenticateToken, async (req, res) => {
  const { enabled } = req.body ?? {};
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled must be true or false' });
  }
  try {
    await setWhatsAppOptOut(req.user!.userId, !enabled, 'settings');
    res.status(200).json({ enabled });
  } catch (error) {
    console.error('Error saving WhatsApp setting:', error);
    res.status(500).json({ error: 'Failed to save WhatsApp setting' });
  }
});

/**
 * GET /api/users/phone/:phone
 * Find user by phone number (only own phone)
 */
router.get('/phone/:phone', 
  authenticateToken,
  verifyUserOwnership,
  verifyPhoneMatch,
  async (req, res) => {
    try {
      const { phone } = req.params;
      
      const user = await findUserByPhone(phone);
      
      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }
      
      res.status(200).json({
        success: true,
        user: {
          _id: user._id,
          phone: user.phone,
          createdAt: user.createdAt
        }
      });
    } catch (error) {
      console.error('Error finding user by phone:', error);
      res.status(500).json({ 
        error: 'Failed to find user',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }
);

/**
 * GET /api/users/:userId
 * Find user by ID (only own user)
 */
router.get('/:userId',
  authenticateToken,
  verifyUserOwnership,
  verifyUserIdMatch,
  async (req, res) => {
    try {
      const { userId } = req.params;

      const user = await findUserById(userId);

      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }

      res.status(200).json({
        success: true,
        user: {
          _id: user._id,
          phone: user.phone,
          createdAt: user.createdAt
        }
      });
    } catch (error) {
      console.error('Error finding user by ID:', error);
      res.status(500).json({
        error: 'Failed to find user',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }
);

/**
 * DELETE /api/users/account
 * Delete own account - removes profile, connections, notifications, and S3 files
 * Keeps users and connection_quota records for audit purposes
 *
 * SECURITY: This is a critical endpoint. It requires:
 * 1. Valid JWT token (authenticateToken)
 * 2. User ownership verification (verifyUserOwnership)
 * 3. Confirmation string in request body
 */
router.delete('/account',
  authenticateToken,
  verifyUserOwnership,
  async (req, res) => {
    try {
      const userId = req.user?.userId;
      const { confirmation } = req.body;

      if (!userId) {
        return res.status(401).json({ error: 'User not authenticated' });
      }

      // Require explicit confirmation
      if (confirmation !== 'DELETE') {
        return res.status(400).json({
          error: 'Confirmation required',
          message: 'Please send confirmation: "DELETE" to proceed with account deletion'
        });
      }

      // Verify the user exists
      const user = await findUserById(userId);
      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }

      console.log(`[ACCOUNT DELETION] Starting deletion for user: ${userId}`);

      // Delete all related data in parallel
      const [
        connectionsDeleted,
        profileDeleted,
        notificationsDeleted,
        filesDeleted
      ] = await Promise.all([
        deleteAllUserConnections(userId),
        deleteProfile(userId),
        deleteAllUserNotifications(userId),
        deleteAllUserFiles(userId)
      ]);

      console.log(`[ACCOUNT DELETION] Completed for user: ${userId}`, {
        connectionsDeleted,
        profileDeleted,
        notificationsDeleted,
        filesDeleted
      });

      res.status(200).json({
        success: true,
        message: 'Account deleted successfully',
        details: {
          connectionsDeleted,
          profileDeleted,
          notificationsDeleted,
          filesDeleted
        }
      });
    } catch (error) {
      console.error('Error deleting account:', error);
      res.status(500).json({
        error: 'Failed to delete account',
        details: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }
);

export default router;

