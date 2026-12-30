import express from 'express';
import { authenticateToken } from '../middleware/auth.js';
import { resolveReminderLink } from '../services/reminderLinkManager.js';

const router = express.Router();

/**
 * GET /api/links/:code
 * Resolve a reminder link code (the `r` in /connections?r=<code>) for the logged-in user.
 *   200 { targetProfileId: string | null }  valid code for this user
 *   410 { error: 'expired' }                this user's code, past its expiry
 *   404 { error: 'not_found' }              unknown code, or a code made for someone else
 */
router.get('/:code', authenticateToken, async (req, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'User ID not found in token' });
    }

    const result = await resolveReminderLink(String(req.params.code), userId);
    if (result.status === 'expired') {
      return res.status(410).json({ error: 'expired' });
    }
    if (result.status === 'not_found') {
      return res.status(404).json({ error: 'not_found' });
    }
    return res.status(200).json({ targetProfileId: result.targetProfileId });
  } catch (error) {
    console.error('Error resolving reminder link:', error);
    return res.status(500).json({ error: 'Failed to resolve link' });
  }
});

export default router;
