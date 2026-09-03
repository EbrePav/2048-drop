import { kv } from '@vercel/kv';
import { verifyInitData } from './_verify.js';
import { getWeekInfo } from './_week.js';

const ADMIN_SECRET = process.env.ADMIN_SECRET || 'drop2048admin';


// Логика недели вынесена в ./_week.js — её же использует рассылка.

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const info = getWeekInfo();

  // ── GET ──────────────────────────────────────────────────────────────
  if (req.method === 'GET') {
    try {
      const { userId } = req.query;
      const [board, resetVersion, reward] = await Promise.all([
        kv.get(info.weekKey).then(b => b || []),
        kv.get('trn_reset_version').then(v => v || 0),
        userId ? kv.get(`reward:${info.weekKey}:${userId}`) : Promise.resolve(null)
      ]);

      return res.status(200).json({
        success: true,
        ...info,
        players: board,
        reward: reward || null,
        resetVersion
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  // ── POST ─────────────────────────────────────────────────────────────
  if (req.method === 'POST') {
    // ── ADMIN ──────────────────────────────────────────────────────────
    if (req.body.adminSecret) {
      if (req.body.adminSecret !== ADMIN_SECRET) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      try {
        const { action, weekKey, userId, link, note } = req.body;

        if (action === 'set_reward') {
          if (!weekKey || !userId) return res.status(400).json({ error: 'Missing weekKey or userId' });
          const reward = { link: link || null, note: note || '', activatedAt: new Date().toISOString() };
          await kv.set(`reward:${weekKey}:${userId}`, reward, { ex: 60 * 60 * 24 * 30 });
          return res.status(200).json({ success: true, reward });
        }

        if (action === 'remove_reward') {
          if (!weekKey || !userId) return res.status(400).json({ error: 'Missing weekKey or userId' });
          await kv.del(`reward:${weekKey}:${userId}`);
          return res.status(200).json({ success: true });
        }

        if (action === 'get_board') {
          const key = weekKey || info.weekKey;
          const board = (await kv.get(key)) || [];
          return res.status(200).json({ success: true, weekKey: key, board });
        }

        if (action === 'clear_board') {
          const key = weekKey || info.weekKey;
          await kv.del(key);
          return res.status(200).json({ success: true, cleared: key });
        }

        if (action === 'remove_player') {
          if (!userId) return res.status(400).json({ error: 'Missing userId' });
          const key = weekKey || info.weekKey;
          let board = (await kv.get(key)) || [];
          board = board.filter(p => String(p.userId) !== String(userId));
          await kv.set(key, board, { ex: 60 * 60 * 24 * 14 });
          return res.status(200).json({ success: true, removed: userId, remaining: board.length });
        }

        if (action === 'force_reset') {
          // Clear board + increment reset version so clients wipe their boards
          const key = weekKey || info.weekKey;
          const newVersion = await kv.incr('trn_reset_version');
          await kv.del(key);
          return res.status(200).json({ success: true, cleared: key, resetVersion: newVersion });
        }

        return res.status(400).json({ error: 'Unknown action' });
      } catch (err) {
        return res.status(500).json({ error: err.message });
      }
    }

    try {
      let { userId, score, name, username, initData } = req.body;

      if (!userId || score === undefined) {
        return res.status(400).json({ error: 'Missing userId or score' });
      }

      // Verify Telegram identity
      const verification = verifyInitData(initData);
      if (!verification.ok) {
        return res.status(403).json({ error: 'Unauthorized: ' + verification.error });
      }
      if (verification.userId !== String(userId)) {
        return res.status(403).json({ error: 'User mismatch' });
      }

      // No submissions on award day (Sunday)
      if (!info.acceptingSubmissions) {
        return res.status(400).json({ error: 'Tournament submissions are closed today' });
      }

      userId = String(userId);
      score = Number(score);

      if (!Number.isFinite(score) || score < 0) {
        return res.status(400).json({ error: 'Invalid score' });
      }

      let board = (await kv.get(info.weekKey)) || [];
      const idx = board.findIndex(p => String(p.userId) === userId);

      const displayName =
        name || username ||
        (idx >= 0 ? board[idx].name : null) ||
        `User${userId.slice(-4)}`;

      if (idx >= 0) {
        if (score > Number(board[idx].score || 0)) {
          board[idx].score = score;
          board[idx].name = displayName;
          board[idx].updatedAt = new Date().toISOString();
        }
      } else {
        board.push({ userId, score, name: displayName, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      }

      board.sort((a, b) => Number(b.score) - Number(a.score));

      // Keep top 100
      if (board.length > 100) board = board.slice(0, 100);

      // TTL: keep for 14 days after week ends
      await kv.set(info.weekKey, board, { ex: 60 * 60 * 24 * 14 });

      const player = board.find(p => String(p.userId) === userId);
      const rank = board.findIndex(p => String(p.userId) === userId) + 1;

      return res.status(200).json({
        success: true,
        rank,
        score: player ? Number(player.score) : score,
        players: board
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
