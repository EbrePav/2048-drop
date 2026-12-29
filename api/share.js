import { kv } from '@vercel/kv';
import crypto from 'crypto';
import { requireUser } from './_verify.js';
import { friendsStatus, activateInvite, checkChallenge, fmt } from './_friends.js';
import { readFileSync } from 'fs';
import { join } from 'path';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const BOT_USERNAME = process.env.BOT_USERNAME || 'Drop2048bot';
const WARMUP_SECRET = 'drop2048';

const SITE = process.env.SITE_URL || 'https://2048-drop-nu.vercel.app';
const CARD_MAX = 300000; // байт base64 — карточка поля обычно втрое меньше

const TXT = {
  ru: { cap: (s) => `⚔️ Мой рекорд в 2048 Drop — <b>${s}</b>\nПобьёшь? 🎮`, invite: '🎮 Залипаю в 2048 Drop. Заходи, проверим, кто лучше!', btn: '▶️ Принять вызов' },
  uk: { cap: (s) => `⚔️ Мій рекорд у 2048 Drop — <b>${s}</b>\nПоб’єш? 🎮`, invite: '🎮 Залипаю у 2048 Drop. Заходь, перевіримо, хто кращий!', btn: '▶️ Прийняти виклик' },
  en: { cap: (s) => `⚔️ My record in 2048 Drop: <b>${s}</b>\nCan you beat it? 🎮`, invite: '🎮 I am hooked on 2048 Drop. Join me and see who is better!', btn: '▶️ Take the challenge' }
};

// Снимок поля приходит с клиента. Принимаем только настоящий JPEG разумного размера.
async function storeCard(base64) {
  if (typeof base64 !== 'string' || !base64 || base64.length > CARD_MAX) return null;
  const buf = Buffer.from(base64, 'base64');
  if (buf.length < 1000 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  const id = crypto.randomUUID();
  await kv.set(`card:${id}`, { jpg: base64 }, { ex: 60 * 60 * 24 * 3 });
  return `${SITE}/api/share?card=${id}`;
}

const PHOTO_URL = 'https://raw.githubusercontent.com/EbrePav/2048-drop/main/share.jpg';

async function tgApi(method, body) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return res.json();
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  // GET ?card=<id> — картинка поля, её забирает сам Telegram
  if (req.method === 'GET' && req.query.card) {
    if (!/^[0-9a-f-]{36}$/.test(String(req.query.card))) return res.status(404).end();
    const card = await kv.get(`card:${req.query.card}`);
    if (!card || !card.jpg) return res.status(404).end();
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    return res.status(200).send(Buffer.from(card.jpg, 'base64'));
  }

  // GET ?mode=warmup&userId=X&secret=Y — one-time photo upload to cache file_id
  if (req.method === 'GET') {
    const { userId, secret } = req.query;
    if (!userId || secret !== WARMUP_SECRET) return res.status(403).json({ error: 'Forbidden' });
    try {
      const existing = await kv.get('share_photo_file_id');
      if (existing) return res.status(200).json({ success: true, cached: true, file_id: existing });

      const fileBuffer = readFileSync(join(process.cwd(), 'share.jpg'));
      const form = new FormData();
      form.append('chat_id', String(userId));
      form.append('caption', '✅ Share image cached!');
      form.append('disable_notification', 'true');
      form.append('photo', new Blob([fileBuffer], { type: 'image/jpeg' }), 'share.jpg');
      const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, { method: 'POST', body: form });
      const d = await r.json();
      if (!d.ok) return res.status(500).json({ success: false, error: d.description });
      const fileId = d.result.photo[d.result.photo.length - 1].file_id;
      await kv.set('share_photo_file_id', fileId, { ex: 60 * 60 * 24 * 365 });
      return res.status(200).json({ success: true, file_id: fileId });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const user = requireUser(req, res);
    if (!user) return;
    const userId = user.userId;
    const { mode } = req.body;

    if (mode === 'friends') {
      return res.status(200).json({ success: true, ...(await friendsStatus(userId)) });
    }
    if (mode === 'activate') {
      return res.status(200).json({ success: true, ...(await activateInvite(user)) });
    }
    if (mode === 'challenge') {
      return res.status(200).json({ success: true, ...(await checkChallenge(user)) });
    }

    const score = Number(req.body.score);
    if (!Number.isFinite(score) || score < 0) return res.status(400).json({ error: 'Invalid score' });

    const t = TXT[req.body.lang] || TXT.en;
    const caption = score > 0 ? t.cap(fmt(score)) : t.invite;
    const reply_markup = {
      inline_keyboard: [[
        { text: t.btn, url: `https://t.me/${BOT_USERNAME}?start=f_${userId}` }
      ]]
    };

    if (mode === 'prepared') {
      // Try cached Telegram file_id first (most reliable)
      const cachedFileId = await kv.get('share_photo_file_id');

      const cardUrl = await storeCard(req.body.image);

      let result;
      if (cardUrl) {
        result = {
          type: 'photo',
          id: 'share_card',
          photo_url: cardUrl,
          thumbnail_url: cardUrl,
          photo_width: 720,
          photo_height: 900,
          caption,
          parse_mode: 'HTML',
          reply_markup
        };
      } else if (cachedFileId) {
        result = {
          type: 'photo',
          id: 'share_invite',
          photo_file_id: cachedFileId,
          caption,
          parse_mode: 'HTML',
          reply_markup
        };
      } else {
        // Use GitHub raw URL — publicly accessible by Telegram
        result = {
          type: 'photo',
          id: 'share_invite',
          photo_url: PHOTO_URL,
          thumbnail_url: PHOTO_URL,
          photo_width: 1152,
          photo_height: 768,
          caption,
          parse_mode: 'HTML',
          reply_markup
        };
      }

      const tgRes = await tgApi('savePreparedInlineMessage', {
        user_id: Number(userId),
        result,
        allow_user_chats: true,
        allow_bot_chats: false,
        allow_group_chats: true,
        allow_channel_posts: true
      });

      if (!tgRes.ok) {
        console.error('savePreparedInlineMessage error:', JSON.stringify(tgRes));
        return res.status(500).json({ error: tgRes.description || 'Telegram API error' });
      }

      return res.status(200).json({ success: true, id: tgRes.result.id });
    }

    // Default: send photo directly to user
    const sendRes = await tgApi('sendPhoto', {
      chat_id: Number(userId),
      photo: PHOTO_URL,
      caption,
      parse_mode: 'HTML',
      reply_markup
    });

    if (!sendRes.ok) {
      return res.status(500).json({ error: sendRes.description || 'Telegram API error' });
    }

    // Cache file_id
    if (sendRes.result && sendRes.result.photo) {
      const fileId = sendRes.result.photo[sendRes.result.photo.length - 1].file_id;
      await kv.set('share_photo_file_id', fileId, { ex: 60 * 60 * 24 * 30 });
    }

    return res.status(200).json({ success: true, sent: true });

  } catch (err) {
    console.error('Share error:', err);
    return res.status(500).json({ error: err.message });
  }
}
