import { kv } from '@vercel/kv';
import { requireUser } from './_verify.js';
import {
  utcDay, getGems, addGems, spendGems,
  POWER_COST, THEME_COST, MERGE_TURN_MAX, MERGE_DAY_MAX, AD_REWARD
} from './_economy.js';

// Кошелёк и темы. Любое действие — только с подписью Telegram.
//   status     баланс, купленные темы, активная тема
//   earn       reason: 'merge' (за слияния, с дневным потолком) | 'ad' (+25)
//   spend      item: 'hammer' | 'swap' — цену знает сервер
//   buy_theme  theme
//   set_theme  theme
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const user = requireUser(req, res);
    if (!user) return;
    const id = user.userId;
    const { action } = req.body;

    if (action === 'status') {
      const [gems, owned, theme] = await Promise.all([
        getGems(id), kv.smembers(`themes:${id}`), kv.get(`theme:${id}`)
      ]);
      return res.status(200).json({
        success: true, gems, themes: owned || [], theme: theme || 'classic', prices: THEME_COST
      });
    }

    if (action === 'earn') {
      if (req.body.reason === 'ad') {
        // Ролик не бывает короче пары секунд — отсекаем накрутку запросами.
        const fresh = await kv.set(`adlock:${id}`, 1, { nx: true, ex: 5 });
        if (!fresh) return res.status(429).json({ error: 'Too fast' });
        return res.status(200).json({ success: true, gems: await addGems(id, AD_REWARD), added: AD_REWARD });
      }

      if (req.body.reason === 'merge') {
        const asked = Number(req.body.amount);
        if (!Number.isInteger(asked) || asked <= 0) return res.status(400).json({ error: 'Invalid amount' });
        const want = Math.min(asked, MERGE_TURN_MAX);
        const capKey = `gemcap:${id}:${utcDay()}`;
        const total = Number(await kv.incrby(capKey, want));
        if (total === want) await kv.expire(capKey, 60 * 60 * 48);
        const added = Math.max(0, Math.min(want, MERGE_DAY_MAX - (total - want)));
        const gems = added ? await addGems(id, added) : await getGems(id);
        return res.status(200).json({ success: true, gems, added });
      }

      return res.status(400).json({ error: 'Invalid reason' });
    }

    if (action === 'spend') {
      const item = String(req.body.item || '');
      if (!Object.hasOwn(POWER_COST, item)) return res.status(400).json({ error: 'Invalid item' });
      const r = await spendGems(id, POWER_COST[item]);
      if (!r.ok) return res.status(400).json({ success: false, error: 'Not enough gems', gems: r.gems });
      return res.status(200).json({ success: true, gems: r.gems });
    }

    if (action === 'buy_theme' || action === 'set_theme') {
      const theme = String(req.body.theme || '');
      if (!Object.hasOwn(THEME_COST, theme)) return res.status(400).json({ error: 'Unknown theme' });
      const cost = THEME_COST[theme];
      const owned = !cost || !!(await kv.sismember(`themes:${id}`, theme));

      if (action === 'set_theme') {
        if (!owned) return res.status(400).json({ error: 'Theme is not owned' });
        await kv.set(`theme:${id}`, theme);
        return res.status(200).json({ success: true, theme });
      }

      let gems;
      if (!owned) {
        // sadd вернёт 1 только одному из двух одновременных запросов.
        const added = await kv.sadd(`themes:${id}`, theme);
        if (added) {
          const r = await spendGems(id, cost);
          if (!r.ok) {
            await kv.srem(`themes:${id}`, theme);
            return res.status(400).json({ success: false, error: 'Not enough gems', gems: r.gems });
          }
          gems = r.gems;
        }
      }
      await kv.set(`theme:${id}`, theme);
      if (gems === undefined) gems = await getGems(id);
      return res.status(200).json({ success: true, gems, theme });
    }

    return res.status(400).json({ error: 'Invalid action' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
