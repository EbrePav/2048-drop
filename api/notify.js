import { kv } from '@vercel/kv';
import { verifyInitData } from './_verify.js';
import { kyivToday } from './_week.js';

// Подписка на сообщения бота.
//   notify:subs      SET    id тех, кому Telegram разрешает писать
//   notify:u:<id>    объект { lang, since, src }
//   seen:<id>        YYYY-MM-DD — когда игрок последний раз заходил
//   notified:<id>    YYYY-MM-DD — когда мы ему последний раз писали
//   rank:<id>        последнее известное место в турнире (для «тебя обошли»)

const DAY = 60 * 60 * 24;

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { action, userId, initData, lang } = req.body || {};
    if (!action || !userId) return res.status(400).json({ error: 'Missing action or userId' });

    // Подписаться за другого нельзя — id должен совпасть с подписью Telegram.
    const v = verifyInitData(initData);
    if (!v.ok) return res.status(403).json({ error: 'Unauthorized: ' + v.error });
    if (v.userId !== String(userId)) return res.status(403).json({ error: 'User mismatch' });

    const id = String(userId);
    const today = kyivToday();

    if (action === 'subscribe') {
      await kv.sadd('notify:subs', id);
      await kv.set(`notify:u:${id}`, {
        lang: String(lang || 'en').slice(0, 2).toLowerCase(),
        since: new Date().toISOString(),
        src: 'webapp'
      }, { ex: DAY * 400 });
      await kv.set(`seen:${id}`, today, { ex: DAY * 60 });
      return res.status(200).json({ success: true, subscribed: true });
    }

    if (action === 'unsubscribe') {
      await kv.srem('notify:subs', id);
      return res.status(200).json({ success: true, subscribed: false });
    }

    // Отметка «заходил сегодня» — по ней решаем, слать ли ежедневное напоминание.
    if (action === 'seen') {
      await kv.set(`seen:${id}`, today, { ex: DAY * 60 });
      return res.status(200).json({ success: true });
    }

    return res.status(400).json({ error: 'Invalid action' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
