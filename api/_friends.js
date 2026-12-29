import { kv } from '@vercel/kv';
import { getWeekInfo } from './_week.js';
import { addGems, turnsKey } from './_economy.js';

// Друзья: приглашения и вызовы.
//   ref:<id>        { by, at }            кто пригласил (ставится один раз)
//   ref_done:<id>   1                     награда за приглашение уже выдана
//   ref_count:<id>  число                 сколько друзей засчитано
//   challenge:<id>  { from, name, score } чей рекорд предложили побить

export const REF_INVITER = 100;
export const REF_FRIEND = 50;
export const REF_TURNS = 25;        // столько ходов друг должен сыграть сам
export const REF_MAX = 50;          // дальше приглашающему не платим
export const CHALLENGE_REWARD = 30;

const SITE = process.env.SITE_URL || 'https://2048-drop-nu.vercel.app';
const DAY = 60 * 60 * 24;

export const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const fmt = (n) => Number(n || 0).toLocaleString('en-US').replace(/,/g, ' ');

const TXT = {
  ru: {
    joined: (n) => `🎉 <b>${esc(n)}</b> теперь тоже играет!\n\nТебе начислено <b>+${REF_INVITER} 💎</b>`,
    beaten: (n, s) => `⚔️ <b>${esc(n)}</b> побил твой рекорд: <b>${fmt(s)}</b>\n\nОтвоюешь? 👇`,
    btn: '🎮 Играть'
  },
  uk: {
    joined: (n) => `🎉 <b>${esc(n)}</b> тепер теж грає!\n\nТобі нараховано <b>+${REF_INVITER} 💎</b>`,
    beaten: (n, s) => `⚔️ <b>${esc(n)}</b> побив твій рекорд: <b>${fmt(s)}</b>\n\nВідвоюєш? 👇`,
    btn: '🎮 Грати'
  },
  en: {
    joined: (n) => `🎉 <b>${esc(n)}</b> is playing too!\n\nYou got <b>+${REF_INVITER} 💎</b>`,
    beaten: (n, s) => `⚔️ <b>${esc(n)}</b> beat your record: <b>${fmt(s)}</b>\n\nTake it back? 👇`,
    btn: '🎮 Play'
  }
};

// Пишем только тем, кто разрешил боту сообщения. Ошибка отправки игру не ломает.
async function tell(userId, make) {
  try {
    if (!(await kv.sismember('notify:subs', String(userId)))) return;
    const profile = await kv.get(`notify:u:${userId}`);
    const t = TXT[(profile && profile.lang) || 'en'] || TXT.en;
    await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: userId, text: make(t), parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: t.btn, web_app: { url: SITE } }]] }
      })
    });
  } catch (_) {}
}

// Человек пришёл по ссылке друга: /start f_<id>. Возвращает вызов или null.
export async function registerInvite(userId, inviterId) {
  if (!inviterId || inviterId === userId) return null;

  const known = Number(await kv.exists(
    `notify:u:${userId}`, `gems:${userId}`, `daily:${userId}`, `game_state:${userId}`
  ));
  const board = (await kv.get('leaderboard')) || [];
  const onBoard = board.some(p => String(p.userId) === userId);
  if (!known && !onBoard) {
    await kv.set(`ref:${userId}`, { by: inviterId, at: new Date().toISOString() }, { nx: true });
  }

  const inviter = board.find(p => String(p.userId) === inviterId);
  if (!inviter || !(Number(inviter.score) > 0)) return null;
  const challenge = { from: inviterId, name: inviter.name || 'Player', score: Number(inviter.score) };
  await kv.set(`challenge:${userId}`, challenge, { ex: DAY * 14 });
  return challenge;
}

export async function friendsStatus(userId) {
  const [ref, done, count, challenge] = await Promise.all([
    kv.get(`ref:${userId}`), kv.get(`ref_done:${userId}`),
    kv.get(`ref_count:${userId}`), kv.get(`challenge:${userId}`)
  ]);
  return {
    invited: Number(count || 0),
    pendingInvite: !!ref && !done,
    challenge: challenge ? { name: challenge.name, score: challenge.score } : null,
    rewards: { inviter: REF_INVITER, friend: REF_FRIEND, challenge: CHALLENGE_REWARD, turns: REF_TURNS }
  };
}

// Награда обоим, когда приглашённый действительно поиграл.
export async function activateInvite(user) {
  const id = user.userId;
  const ref = await kv.get(`ref:${id}`);
  if (!ref) return { pendingInvite: false };

  const turns = Number((await kv.hget(turnsKey(getWeekInfo().weekKey), id)) || 0);
  if (turns < REF_TURNS) return { pendingInvite: true, turns };

  if (!(await kv.set(`ref_done:${id}`, 1, { nx: true }))) return { pendingInvite: false };
  const gems = await addGems(id, REF_FRIEND);
  const count = Number(await kv.incr(`ref_count:${ref.by}`));
  if (count <= REF_MAX) {
    await addGems(ref.by, REF_INVITER);
    await tell(ref.by, t => t.joined(user.name || 'Player'));
  }
  return { pendingInvite: false, reward: REF_FRIEND, gems };
}

// Счёт берём из партии, сохранённой на сервере.
export async function checkChallenge(user) {
  const id = user.userId;
  const [ch, state] = await Promise.all([kv.get(`challenge:${id}`), kv.get(`game_state:${id}`)]);
  if (!ch) return { beaten: false, challenge: null };
  const score = Number((state && state.score) || 0);
  if (score <= Number(ch.score)) return { beaten: false };

  // del вернёт 1 только одному запросу — награда не задвоится.
  if (!(await kv.del(`challenge:${id}`))) return { beaten: false, challenge: null };
  const fresh = await kv.set(`challenge_won:${id}:${ch.from}`, 1, { nx: true, ex: DAY * 7 });
  const reward = fresh ? CHALLENGE_REWARD : 0;
  const gems = reward ? await addGems(id, reward) : undefined;
  if (fresh) await tell(ch.from, t => t.beaten(user.name || 'Player', score));
  return { beaten: true, name: ch.name, reward, gems };
}
