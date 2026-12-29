import { kv } from '@vercel/kv';
import { requireUser } from './_verify.js';
import { getGems } from './_economy.js';

// Только сообщает, дошла ли оплата. Гемы начисляет вебхук, когда Telegram
// подтвердит платёж, — иначе их можно было получить, не заплатив.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const user = requireUser(req, res);
    if (!user) return;

    const { purchaseToken } = req.body;
    if (!purchaseToken) return res.status(400).json({ error: 'Missing purchaseToken' });

    const purchase = await kv.get(`purchase:${purchaseToken}`);
    if (!purchase || String(purchase.userId) !== user.userId) {
      return res.status(404).json({ error: 'Purchase not found' });
    }
    if (purchase.status !== 'completed') {
      return res.status(200).json({ success: true, pending: true });
    }
    return res.status(200).json({ success: true, gems: await getGems(user.userId) });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
