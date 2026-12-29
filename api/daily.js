import { kv } from '@vercel/kv';
import { requireUser } from './_verify.js';
import { addGems } from './_economy.js';
import { questsForDay } from './_quests.js';

const DAILY_REWARDS = [5, 8, 12, 16, 20, 25, 35];

function getUtcDayKey(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getYesterdayUtcDayKey(date = new Date()) {
  const prev = new Date(Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() - 1,
    0, 0, 0, 0
  ));
  return getUtcDayKey(prev);
}

function getNextResetIso(date = new Date()) {
  const next = new Date(Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1,
    0, 0, 0, 0
  ));
  return next.toISOString();
}

function buildStatus(state, now = new Date()) {
  const today = getUtcDayKey(now);
  const yesterday = getYesterdayUtcDayKey(now);
  const nextResetUtc = getNextResetIso(now);
  const secondsUntilReset = Math.max(
    0,
    Math.floor((new Date(nextResetUtc).getTime() - now.getTime()) / 1000)
  );

  let streakIndex = Number.isInteger(state.streakIndex) ? state.streakIndex : 0;
  const lastClaimDay = state.lastClaimDay || '';

  if (!lastClaimDay) {
    streakIndex = 0;
  } else if (lastClaimDay === today) {
    streakIndex = Number.isInteger(state.streakIndex) ? state.streakIndex : 0;
  } else if (lastClaimDay === yesterday) {
    streakIndex = (Number.isInteger(state.streakIndex) ? state.streakIndex : 0) + 1;
    if (streakIndex >= DAILY_REWARDS.length) streakIndex = 0;
  } else {
    streakIndex = 0;
  }

  const canClaim = lastClaimDay !== today;
  const currentDay = streakIndex + 1;
  const reward = DAILY_REWARDS[streakIndex] || DAILY_REWARDS[0];

  return {
    success: true,
    canClaim,
    streakIndex,
    currentDay,
    reward,
    todayUtc: today,
    lastClaimDay,
    nextResetUtc,
    secondsUntilReset,
    rewards: DAILY_REWARDS
  };
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      let { userId } = req.query;

      if (!userId) {
        return res.status(400).json({ error: 'Missing userId' });
      }

      userId = String(userId);
      const dailyKey = `daily:${userId}`;
      const today = getUtcDayKey();
      const [state, claimed] = await Promise.all([
        kv.get(dailyKey).then(v => v || {}),
        kv.smembers(`quests:${userId}:${today}`)
      ]);

      return res.status(200).json({
        ...buildStatus(state),
        questDay: today,
        quests: questsForDay(today),
        questsClaimed: claimed || []
      });
    }

    if (req.method === 'POST') {
      const user = requireUser(req, res);
      if (!user) return;
      const userId = user.userId;
      const { action } = req.body;

      const now = new Date();
      const today = getUtcDayKey(now);
      const yesterday = getYesterdayUtcDayKey(now);
      const nextResetUtc = getNextResetIso(now);

      if (action === 'quest_claim') {
        const quests = questsForDay(today);
        const quest = quests.find(q => q.id === req.body.questId);
        // День сверяем: награду за вчерашнее задание сегодня не выдаём.
        if (!quest || req.body.day !== today) {
          return res.status(400).json({ error: 'Quest expired' });
        }
        const key = `quests:${userId}:${today}`;
        if (quest.type === 'chest') {
          const done = (await kv.smembers(key)) || [];
          if (!quests.every(q => q.type === 'chest' || done.includes(q.id))) {
            return res.status(400).json({ error: 'Finish the other quests first' });
          }
        }
        if (!(await kv.sadd(key, quest.id))) {
          return res.status(400).json({ error: 'Already claimed' });
        }
        await kv.expire(key, 60 * 60 * 48);
        return res.status(200).json({
          success: true, questId: quest.id, reward: quest.reward,
          gems: await addGems(userId, quest.reward)
        });
      }

      if (action !== 'claim') {
        return res.status(400).json({ error: 'Invalid action' });
      }

      const multiplier = Number(req.body.multiplier || 1);
      if (![1, 2].includes(multiplier)) {
        return res.status(400).json({ error: 'Invalid multiplier' });
      }

      const dailyKey = `daily:${userId}`;
      const state = (await kv.get(dailyKey)) || {};

      const lastClaimDay = state.lastClaimDay || '';
      if (lastClaimDay === today) {
        return res.status(400).json({
          success: false,
          error: 'Already claimed today',
          nextResetUtc
        });
      }

      let streakIndex = Number.isInteger(state.streakIndex) ? state.streakIndex : 0;

      if (!lastClaimDay) {
        streakIndex = 0;
      } else if (lastClaimDay === yesterday) {
        streakIndex = streakIndex + 1;
        if (streakIndex >= DAILY_REWARDS.length) streakIndex = 0;
      } else {
        streakIndex = 0;
      }

      const baseReward = DAILY_REWARDS[streakIndex] || DAILY_REWARDS[0];
      const finalReward = baseReward * multiplier;

      // Два быстрых нажатия не должны выдать бонус дважды.
      const lock = await kv.set(`daily_lock:${userId}:${today}`, 1, { nx: true, ex: 60 * 60 * 48 });
      if (!lock) {
        return res.status(400).json({ success: false, error: 'Already claimed today', nextResetUtc });
      }
      const nextGems = await addGems(userId, finalReward);
      await kv.set(dailyKey, {
        streakIndex,
        lastClaimDay: today,
        lastClaimAmount: finalReward,
        updatedAt: new Date().toISOString()
      });

      return res.status(200).json({
        success: true,
        reward: finalReward,
        baseReward,
        multiplier,
        gems: nextGems,
        streakIndex,
        currentDay: streakIndex + 1,
        lastClaimDay: today,
        nextResetUtc
      });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
