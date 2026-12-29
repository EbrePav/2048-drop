import { kv } from '@vercel/kv';
import { addGems } from './_economy.js';
import { registerInvite, esc, fmt } from './_friends.js';

async function answerPreCheckoutQuery(botToken, preCheckoutQueryId, ok, errorMessage = '') {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/answerPreCheckoutQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pre_checkout_query_id: preCheckoutQueryId,
      ok,
      error_message: errorMessage || undefined
    })
  });
  return res.json();
}

// Настоящий ли платёж. Если секрет вебхука задан, запрос точно от Telegram.
// Если нет — ищем платёж в списке операций самого бота.
async function isRealPayment(botToken, sp, secretChecked) {
  if (secretChecked) return true;
  const LIMIT = 100;
  for (let page = 0; page < 30; page++) {
    const r = await fetch(`https://api.telegram.org/bot${botToken}/getStarTransactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ offset: page * LIMIT, limit: LIMIT })
    });
    const d = await r.json();
    if (!d.ok) throw new Error('getStarTransactions: ' + d.description);
    const list = d.result.transactions || [];
    if (list.some(t => t.id === sp.telegram_payment_charge_id && t.source &&
        t.source.invoice_payload === sp.invoice_payload)) return true;
    if (list.length < LIMIT) return false;
  }
  return false;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).send('Method not allowed');
  }

  try {
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET;

    if (!botToken) {
      return res.status(500).send('Missing TELEGRAM_BOT_TOKEN');
    }

    if (secret) {
      const headerSecret = req.headers['x-telegram-bot-api-secret-token'];
      if (headerSecret !== secret) {
        return res.status(401).send('Invalid secret');
      }
    }

    const update = req.body || {};

    // 0. /start command — required for AdGram and other ad networks
    if (update.message && update.message.text && update.message.text.startsWith('/start')) {
      const chatId = update.message.chat.id;
      const lang = update.message.from && update.message.from.language_code;
      const isUk = lang === 'uk';
      const isRu = lang === 'ru' || isUk;

      // Пришёл по ссылке друга: t.me/бот?start=f_<id>
      const m = /^\/start\s+f_(\d{1,20})$/.exec(update.message.text.trim());
      let challenge = null;
      if (m && update.message.chat.type === 'private') {
        try { challenge = await registerInvite(String(chatId), m[1]); } catch (_) {}
      }

      let text = isRu
        ? (isUk
          ? '🎮 <b>DROP 2048</b> — кидай кубики, з\'єднуй числа, бий рекорди!\n\nНатисни кнопку нижче щоб грати 👇'
          : '🎮 <b>DROP 2048</b> — бросай кубики, соединяй числа, бей рекорды!\n\nНажми кнопку ниже чтобы играть 👇')
        : '🎮 <b>DROP 2048</b> — drop tiles, merge numbers, set new records!\n\nTap the button below to play 👇';

      if (challenge) {
        const who = `<b>${esc(challenge.name)}</b>`, pts = `<b>${fmt(challenge.score)}</b>`;
        text = (isUk ? `⚔️ ${who} кидає тобі виклик: ${pts} очок!`
          : isRu ? `⚔️ ${who} бросает тебе вызов: ${pts} очков!`
          : `⚔️ ${who} challenges you: ${pts} points!`) + '\n\n' + text;
      }

      const btnText = isRu ? (isUk ? '🎮 Грати' : '🎮 Играть') : '🎮 Play';

      // Нажатие /start само по себе разрешает боту писать этому человеку.
      try {
        await kv.sadd('notify:subs', String(chatId));
        await kv.set(`notify:u:${chatId}`, {
          lang: String(lang || 'en').slice(0, 2).toLowerCase(),
          since: new Date().toISOString(),
          src: 'start'
        }, { ex: 60 * 60 * 24 * 400 });
      } catch (_) {}

      await fetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          photo: 'https://2048-drop-nu.vercel.app/promo.png',
          caption: text,
          parse_mode: 'HTML',
          reply_markup: {
            inline_keyboard: [[
              { text: btnText, web_app: { url: 'https://2048-drop-nu.vercel.app' } }
            ]]
          }
        })
      });
      return res.status(200).json({ ok: true });
    }

    // 1. Pre-checkout: MUST answer within 10 seconds
    if (update.pre_checkout_query) {
      const q = update.pre_checkout_query;

      // Optional payload validation
      let payload = null;
      try {
        payload = JSON.parse(q.invoice_payload || '{}');
      } catch (_) {}

      if (!payload || !payload.purchaseToken || !payload.userId) {
        await answerPreCheckoutQuery(
          botToken,
          q.id,
          false,
          'Invalid purchase payload'
        );
        return res.status(200).json({ ok: true });
      }

      const purchase = await kv.get(`purchase:${payload.purchaseToken}`);
      if (!purchase) {
        await answerPreCheckoutQuery(
          botToken,
          q.id,
          false,
          'Purchase not found'
        );
        return res.status(200).json({ ok: true });
      }

      if (String(purchase.userId) !== String(payload.userId)) {
        await answerPreCheckoutQuery(
          botToken,
          q.id,
          false,
          'Purchase user mismatch'
        );
        return res.status(200).json({ ok: true });
      }

      // Несколько счетов со скидкой открыть можно, оплатить — только один.
      if (purchase.itemId === 'gems100_first' && (await kv.get(`first_buy:${purchase.userId}`))) {
        await answerPreCheckoutQuery(botToken, q.id, false, 'First purchase discount already used');
        return res.status(200).json({ ok: true });
      }

      await answerPreCheckoutQuery(botToken, q.id, true);
      return res.status(200).json({ ok: true });
    }

    // 2. Successful payment: grant gems exactly once
    if (update.message && update.message.successful_payment) {
      const sp = update.message.successful_payment;

      let payload = null;
      try {
        payload = JSON.parse(sp.invoice_payload || '{}');
      } catch (_) {}

      if (!payload || !payload.purchaseToken) {
        return res.status(200).json({ ok: true });
      }

      const purchaseKey = `purchase:${payload.purchaseToken}`;
      const purchase = await kv.get(purchaseKey);

      if (!purchase) {
        return res.status(200).json({ ok: true });
      }

      if (purchase.status === 'completed') {
        return res.status(200).json({ ok: true, alreadyProcessed: true });
      }

      if (!(await isRealPayment(botToken, sp, !!secret))) {
        // Не 200: если платёж настоящий и ещё не виден в списке, Telegram повторит.
        console.error('Unverified payment');
        return res.status(500).send('Payment is not confirmed yet');
      }

      // Telegram может прислать событие повторно — начисляем один раз.
      const first = await kv.set(`paid:${sp.telegram_payment_charge_id}`, 1, { nx: true });
      if (!first) return res.status(200).json({ ok: true, alreadyProcessed: true });

      const nextGems = await addGems(purchase.userId, Number(purchase.gems || 0));
      if (purchase.itemId === 'gems100_first') await kv.set(`first_buy:${purchase.userId}`, '1');
      await kv.set(purchaseKey, {
        ...purchase,
        status: 'completed',
        telegram_payment_charge_id: sp.telegram_payment_charge_id,
        provider_payment_charge_id: sp.provider_payment_charge_id || null,
        completedAt: new Date().toISOString()
      });

      return res.status(200).json({ ok: true, gems: nextGems });
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    return res.status(500).send(err.message);
  }
}
