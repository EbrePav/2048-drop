import { kv } from '@vercel/kv';
import { verifyInitData } from './_verify.js';
import { isPlausibleScore, looksSuspicious } from './_score.js';
import { turnsKey } from './_economy.js';
import { getWeekInfo, getAwardWeekKey, getAwardWeekInfo, getClaimDeadline } from './_week.js';

// Сколько мест получают призы и к кому идти, если ссылку не положили вовремя.
const PRIZE_PLACES = Number(process.env.TOURNAMENT_PRIZE_PLACES || 3);
const MODERATOR = process.env.MODERATOR_USERNAME || '@Midnightvv';

// Без ADMIN_SECRET админка закрыта: запасной пароль лежал в открытом репозитории.
const ADMIN_SECRET = process.env.ADMIN_SECRET;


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
      // Награда сюда намеренно не попадает: GET открыт и не проверяет подпись
      // Telegram, поэтому по чужому userId можно было забрать чужой приз.
      // Ссылку отдаёт только POST reward_status с проверенной подписью.
      const [board, resetVersion] = await Promise.all([
        kv.get(info.weekKey).then(b => b || []),
        kv.get('trn_reset_version').then(v => v || 0)
      ]);

      return res.status(200).json({
        success: true,
        ...info,
        players: board,
        prizePlaces: PRIZE_PLACES,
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
      if (!ADMIN_SECRET || req.body.adminSecret !== ADMIN_SECRET) {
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

        // Разложить призы по местам одним вызовом: userId берутся из таблицы,
        // искать их вручную не нужно. links[0] — первое место и так далее.
        if (action === 'set_rewards') {
          const key = weekKey || getAwardWeekKey();
          const board = (await kv.get(key)) || [];
          const links = Array.isArray(req.body.links) ? req.body.links : [];
          const assigned = [];
          const limit = Math.min(links.length, board.length, PRIZE_PLACES);
          for (let i = 0; i < limit; i++) {
            if (!links[i]) continue;
            const p = board[i];
            const reward = { link: links[i], note: note || '', rank: i + 1, activatedAt: new Date().toISOString() };
            await kv.set(`reward:${key}:${p.userId}`, reward, { ex: 60 * 60 * 24 * 30 });
            assigned.push({ rank: i + 1, userId: p.userId, name: p.name, link: links[i] });
          }
          return res.status(200).json({ success: true, weekKey: key, assigned });
        }

        // Подарок передан вручную — убрать блок у победителя.
        if (action === 'mark_delivered') {
          if (!userId) return res.status(400).json({ error: 'Missing userId' });
          const key = weekKey || getAwardWeekKey();
          await kv.set(`reward:${key}:${userId}`, {
            delivered: true, note: note || '', deliveredAt: new Date().toISOString()
          }, { ex: 60 * 60 * 24 * 30 });
          return res.status(200).json({ success: true, weekKey: key, userId });
        }

        // Кто в призах и у кого уже лежит ссылка.
        if (action === 'list_rewards') {
          const key = weekKey || getAwardWeekKey();
          const board = (await kv.get(key)) || [];
          const top = board.slice(0, PRIZE_PLACES);
          const rewards = await Promise.all(top.map(p => kv.get(`reward:${key}:${p.userId}`)));
          // Сколько ходов сервер видел у каждого. suspicious — повод посмотреть
          // на результат глазами до выдачи приза, а не доказательство.
          const turns = (await kv.hgetall(turnsKey(key))) || {};
          return res.status(200).json({
            success: true,
            weekKey: key,
            moderator: MODERATOR,
            places: top.map((p, i) => ({
              rank: i + 1,
              userId: p.userId,
              name: p.name,
              score: p.score,
              turns: Number(turns[p.userId] || 0),
              suspicious: looksSuspicious(p.score, Number(turns[p.userId] || 0)),
              link: (rewards[i] && rewards[i].link) || null,
              claimed: !!(rewards[i] && rewards[i].claimedAt),
              delivered: !!(rewards[i] && rewards[i].delivered)
            }))
          });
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

    // ── ПРИЗ ПОБЕДИТЕЛЮ ────────────────────────────────────────────────
    // Кто в призах — решает сама таблица, а не то, что прислал клиент.
    if (req.body.action === 'reward_status') {
      try {
        const verification = verifyInitData(req.body.initData);
        if (!verification.ok) {
          return res.status(403).json({ error: 'Unauthorized: ' + verification.error });
        }
        const uid = verification.userId;
        const key = getAwardWeekKey();
        const board = (await kv.get(key)) || [];
        const rank = board.findIndex(p => String(p.userId) === uid) + 1;

        if (!rank || rank > PRIZE_PLACES) {
          return res.status(200).json({ success: true, eligible: false });
        }

        const reward = await kv.get(`reward:${key}:${uid}`);

        // Подарок уже вручён руками — блок больше не показываем.
        if (reward && reward.delivered) {
          return res.status(200).json({ success: true, eligible: false });
        }

        return res.status(200).json({
          success: true,
          eligible: true,
          rank,
          weekKey: key,
          // Вне дня награждения приз относится к прошедшей неделе, а на экране
          // висит таблица текущей — без пометки это сбивает с толку.
          pastWeek: !getWeekInfo().isAwardDay,
          weekFrom: getAwardWeekInfo().mondayIso,
          weekTo: getAwardWeekInfo().saturdayIso,
          claimUntil: getClaimDeadline().toISOString(),
          link: (reward && reward.link) || null,
          note: (reward && reward.note) || '',
          claimed: !!(reward && reward.claimedAt),
          moderator: MODERATOR
        });
      } catch (err) {
        return res.status(500).json({ error: err.message });
      }
    }

    // Победитель открыл ссылку — запоминаем, чтобы не показывать кнопку вечно.
    if (req.body.action === 'reward_claimed') {
      try {
        const verification = verifyInitData(req.body.initData);
        if (!verification.ok) {
          return res.status(403).json({ error: 'Unauthorized: ' + verification.error });
        }
        const uid = verification.userId;
        const key = getAwardWeekKey();
        const board = (await kv.get(key)) || [];
        const rank = board.findIndex(p => String(p.userId) === uid) + 1;
        if (!rank || rank > PRIZE_PLACES) {
          return res.status(200).json({ success: true, eligible: false });
        }

        const reward = (await kv.get(`reward:${key}:${uid}`)) || {};
        if (!reward.claimedAt) {
          await kv.set(`reward:${key}:${uid}`, {
            ...reward, claimedAt: new Date().toISOString()
          }, { ex: 60 * 60 * 24 * 30 });
        }
        return res.status(200).json({ success: true, claimed: true });
      } catch (err) {
        return res.status(500).json({ error: err.message });
      }
    }

    try {
      let { userId, score, initData } = req.body;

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

      if (!isPlausibleScore(score)) {
        return res.status(400).json({ error: 'Invalid score' });
      }

      let board = (await kv.get(info.weekKey)) || [];
      const idx = board.findIndex(p => String(p.userId) === userId);

      const displayName =
        verification.name ||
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
