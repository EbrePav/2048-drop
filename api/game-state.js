import { kv } from '@vercel/kv';
import { requireUser } from './_verify.js';
import { getWeekInfo } from './_week.js';
import { turnsKey } from './_economy.js';

// Партия игрока. Всё через POST с подписью Telegram: раньше по чужому id
// можно было прочитать, переписать или стереть чужую игру.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const user = requireUser(req, res);
    if (!user) return;
    const { action, state, turn } = req.body;
    const key = `game_state:${user.userId}`;

    if (action === 'load') {
      return res.status(200).json({ success: true, state: (await kv.get(key)) || null });
    }

    if (action === 'save') {
      if (!state || typeof state !== 'object' || !Array.isArray(state.grid)) {
        return res.status(400).json({ error: 'Missing or invalid state' });
      }
      if (JSON.stringify(state).length > 10000) {
        return res.status(413).json({ error: 'State is too large' });
      }
      await kv.set(key, { ...state, updatedAt: new Date().toISOString() });

      // Счётчик ходов: по нему видно, наиграл ли человек свой результат,
      // и засчитывается приглашённый друг.
      if (turn) {
        const tk = turnsKey(getWeekInfo().weekKey);
        const n = await kv.hincrby(tk, user.userId, 1);
        if (Number(n) === 1) await kv.expire(tk, 60 * 60 * 24 * 21);
      }
      return res.status(200).json({ success: true });
    }

    if (action === 'clear') {
      await kv.del(key);
      return res.status(200).json({ success: true });
    }

    return res.status(400).json({ error: 'Invalid action' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
