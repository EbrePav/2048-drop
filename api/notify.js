import { kv } from '@vercel/kv';
import { verifyInitData } from './_verify.js';
import { getWeekInfo, kyivToday, daysBetween } from './_week.js';

// Подписка на сообщения бота + ежедневная рассылка.
// Оба дела живут в одном файле намеренно: на тарифе Hobby у Vercel
// лимит 12 функций на деплой, и отдельный эндпоинт под рассылку в него не влезал.
//
//   notify:subs      SET    id тех, кому Telegram разрешает писать
//   notify:u:<id>    объект { lang, since, src }
//   seen:<id>        YYYY-MM-DD — когда игрок последний раз заходил
//   notified:<id>    YYYY-MM-DD — когда мы ему последний раз писали
//   rank:<id>        последнее известное место в турнире («тебя обошли»)

export const config = { maxDuration: 60 };

const DAY = 60 * 60 * 24;
const SITE = process.env.SITE_URL || 'https://2048-drop-nu.vercel.app';

// Картинки рассылки. Положи файлы в корень проекта и впиши пути.
// Пока null — сообщения уходят текстом, всё работает и без картинок.
const IMAGES = {
  award:      null, // '/notify-award.png'
  tournament: null, // '/notify-tournament.png'
  comeback:   null  // '/notify-comeback.png'
};

const TXT = {
  ru: {
    award:     (p) => `🏆 <b>Ты в призах!</b>\n\nТурнир недели закончился — ты занял <b>${p.rank} место</b> из ${p.total}.\nЗабери награду в игре 👇`,
    lastday:   (p) => `⏳ <b>Сегодня последний день турнира</b>\n\nТы <b>${p.rank}-й</b> из ${p.total}. Счёт принимается до полуночи — ещё можно подняться 👇`,
    overtaken: (p) => `😤 <b>Тебя обошли</b>\n\nБыл ${p.prev}-й, стал <b>${p.rank}-й</b>. Вернём позицию? 👇`,
    comeback:  (p) => `🎲 <b>Давно не виделись</b>\n\n${p.best ? `Твой рекорд — <b>${p.best}</b>. Побьёшь?` : 'Кубики скучают.'} 👇`,
    daily: [
      ()  => `🎁 <b>Ежедневный бонус ждёт</b>\n\nЗабери гемы и сыграй партию 👇`,
      (p) => `📈 ${p.best ? `Твой рекорд — <b>${p.best}</b>.` : 'Рекорд сам себя не поставит.'}\n\nСегодня хороший день, чтобы его побить 👇`,
      (p) => `🏆 <b>Турнир недели идёт</b>\n\n${p.rank ? `Ты <b>${p.rank}-й</b> из ${p.total}.` : 'Ты ещё не в таблице.'} Успей подняться выше 👇`
    ],
    standing: [
      (p) => `🏆 Ты <b>${p.rank}-й</b> из ${p.total} в турнире недели\n\nДо закрытия ${p.left}. Удержишь позицию? 👇`,
      (p) => `📊 <b>Турнирная таблица</b>\n\nТвоё место — <b>${p.rank}</b> из ${p.total}, до закрытия ${p.left} 👇`
    ],
    join: (p) => `🎯 <b>Тебя ещё нет в таблице недели</b>\n\nОдна партия — и ты в турнире. До закрытия ${p.left} 👇`,
    newweek: (p) => `🏁 <b>Турнир недели закрыт</b>\n\nНовый стартует через ${p.left}. Готовься 👇`,
    d: { d: 'дн.', h: 'ч.', m: 'мин.' },
    btn: '🎮 Играть'
  },
  uk: {
    award:     (p) => `🏆 <b>Ти в призах!</b>\n\nТурнір тижня завершився — ти посів <b>${p.rank} місце</b> з ${p.total}.\nЗабери нагороду в грі 👇`,
    lastday:   (p) => `⏳ <b>Сьогодні останній день турніру</b>\n\nТи <b>${p.rank}-й</b> з ${p.total}. Рахунок приймається до опівночі — ще можна піднятися 👇`,
    overtaken: (p) => `😤 <b>Тебе обійшли</b>\n\nБув ${p.prev}-й, став <b>${p.rank}-й</b>. Повернемо позицію? 👇`,
    comeback:  (p) => `🎲 <b>Давно не бачились</b>\n\n${p.best ? `Твій рекорд — <b>${p.best}</b>. Поб'єш?` : 'Кубики сумують.'} 👇`,
    daily: [
      ()  => `🎁 <b>Щоденний бонус чекає</b>\n\nЗабери гемів і зіграй партію 👇`,
      (p) => `📈 ${p.best ? `Твій рекорд — <b>${p.best}</b>.` : 'Рекорд сам себе не поставить.'}\n\nСьогодні гарний день, щоб його побити 👇`,
      (p) => `🏆 <b>Турнір тижня триває</b>\n\n${p.rank ? `Ти <b>${p.rank}-й</b> з ${p.total}.` : 'Ти ще не в таблиці.'} Встигни піднятися вище 👇`
    ],
    standing: [
      (p) => `🏆 Ти <b>${p.rank}-й</b> з ${p.total} у турнірі тижня\n\nДо закриття ${p.left}. Утримаєш позицію? 👇`,
      (p) => `📊 <b>Турнірна таблиця</b>\n\nТвоє місце — <b>${p.rank}</b> з ${p.total}, до закриття ${p.left} 👇`
    ],
    join: (p) => `🎯 <b>Тебе ще немає в таблиці тижня</b>\n\nОдна партія — і ти в турнірі. До закриття ${p.left} 👇`,
    newweek: (p) => `🏁 <b>Турнір тижня закрито</b>\n\nНовий стартує через ${p.left}. Готуйся 👇`,
    d: { d: 'дн.', h: 'год.', m: 'хв.' },
    btn: '🎮 Грати'
  },
  en: {
    award:     (p) => `🏆 <b>You placed!</b>\n\nThe weekly tournament is over — you finished <b>#${p.rank}</b> of ${p.total}.\nClaim your reward 👇`,
    lastday:   (p) => `⏳ <b>Last day of the tournament</b>\n\nYou're <b>#${p.rank}</b> of ${p.total}. Scores count until midnight — there's still time 👇`,
    overtaken: (p) => `😤 <b>You've been overtaken</b>\n\nYou were #${p.prev}, now <b>#${p.rank}</b>. Take it back? 👇`,
    comeback:  (p) => `🎲 <b>Long time no see</b>\n\n${p.best ? `Your best is <b>${p.best}</b>. Beat it?` : 'The tiles miss you.'} 👇`,
    daily: [
      ()  => `🎁 <b>Your daily bonus is waiting</b>\n\nGrab the gems and play a round 👇`,
      (p) => `📈 ${p.best ? `Your best is <b>${p.best}</b>.` : "A record won't set itself."}\n\nToday's a good day to beat it 👇`,
      (p) => `🏆 <b>The weekly tournament is live</b>\n\n${p.rank ? `You're <b>#${p.rank}</b> of ${p.total}.` : "You're not on the board yet."} Climb higher 👇`
    ],
    standing: [
      (p) => `🏆 You're <b>#${p.rank}</b> of ${p.total} this week\n\n${p.left} until it closes. Holding your spot? 👇`,
      (p) => `📊 <b>Tournament standings</b>\n\nYou're <b>#${p.rank}</b> of ${p.total}, ${p.left} left 👇`
    ],
    join: (p) => `🎯 <b>You're not on this week's board yet</b>\n\nOne round puts you in. ${p.left} until it closes 👇`,
    newweek: (p) => `🏁 <b>This week's tournament is closed</b>\n\nA new one starts in ${p.left}. Get ready 👇`,
    d: { d: 'd', h: 'h', m: 'm' },
    btn: '🎮 Play'
  }
};

// «2 дн.» / «18 ч.» — грубо, но человеку этого достаточно.
function timeLeft(t, seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  if (s >= 86400) return Math.round(s / 86400) + ' ' + t.d.d;
  if (s >= 3600)  return Math.round(s / 3600) + ' ' + t.d.h;
  return Math.max(1, Math.round(s / 60)) + ' ' + t.d.m;
}

function pack(lang) { return TXT[lang] || TXT.en; }

// Что отправить игроку. priority 'key' — важное, доходит и до активных.
export function pickMessage(ctx) {
  const t = pack(ctx.lang);
  const p = { rank: ctx.rank, prev: ctx.prevRank, total: ctx.total, best: ctx.best };

  if (ctx.isAwardDay && ctx.rank && ctx.rank <= 3)
    return { key: 'award', priority: 'key', text: t.award(p), image: IMAGES.award };

  if (ctx.isLastDay && ctx.rank)
    return { key: 'lastday', priority: 'key', text: t.lastday(p), image: IMAGES.tournament };

  if (ctx.rank && ctx.prevRank && ctx.rank > ctx.prevRank)
    return { key: 'overtaken', priority: 'key', text: t.overtaken(p), image: IMAGES.tournament };

  // Активному игроку «заходи поиграть» писать незачем — он только что играл.
  // Ему идёт то, что несёт информацию: место в таблице и сколько осталось.
  if (ctx.playedToday) {
    const left = timeLeft(t, ctx.isAwardDay ? ctx.secondsUntilNewWeek : ctx.secondsUntilAward);
    if (ctx.isAwardDay)
      return { key: 'newweek', priority: 'soft', text: t.newweek({ left }), image: IMAGES.tournament };
    if (ctx.rank) {
      const v = t.standing[ctx.dayIndex % t.standing.length];
      return { key: 'standing', priority: 'soft', text: v({ rank: ctx.rank, total: ctx.total, left }), image: null };
    }
    return { key: 'join', priority: 'soft', text: t.join({ left }), image: null };
  }

  if (ctx.daysSinceSeen >= 3)
    return { key: 'comeback', priority: 'soft', text: t.comeback(p), image: IMAGES.comeback };

  const variant = t.daily[ctx.dayIndex % t.daily.length];
  return { key: 'daily', priority: 'soft', text: variant(p), image: null };
}

async function send(botToken, chatId, msg, btn) {
  const markup = { inline_keyboard: [[{ text: btn, web_app: { url: SITE } }]] };
  const url = msg.image
    ? `https://api.telegram.org/bot${botToken}/sendPhoto`
    : `https://api.telegram.org/bot${botToken}/sendMessage`;
  const body = msg.image
    ? { chat_id: chatId, photo: SITE + msg.image, caption: msg.text, parse_mode: 'HTML', reply_markup: markup }
    : { chat_id: chatId, text: msg.text, parse_mode: 'HTML', reply_markup: markup };

  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

// ── ДЕЙСТВИЯ ИГРОКА ───────────────────────────────────────────────────
async function userActions(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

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

  // Отметка «заходил сегодня»: по ней рассылка решает, нужно ли напоминание.
  if (action === 'seen') {
    await kv.set(`seen:${id}`, today, { ex: DAY * 60 });
    return res.status(200).json({ success: true });
  }

  return res.status(400).json({ error: 'Invalid action' });
}

// ── РАССЫЛКА ──────────────────────────────────────────────────────────
async function broadcast(req, res) {
  // Без секрета закрыто наглухо: открытая рассылка по своим игрокам —
  // это чужая кнопка «спам» на твоей аудитории.
  const secret = process.env.CRON_SECRET;
  if (!secret) return res.status(503).json({ error: 'CRON_SECRET is not set — broadcast disabled' });

  const auth = req.headers.authorization || '';
  const viaQuery = req.query && req.query.key;
  if (auth !== `Bearer ${secret}` && viaQuery !== secret) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) return res.status(500).json({ error: 'Missing TELEGRAM_BOT_TOKEN' });

  const q = req.query || {};
  const dryRun = q.dry === '1' || q.dry === 'true';

  // preview=<userId> — прислать себе по одному образцу каждого текста.
  // Правила про «кому и как часто» здесь не действуют, это витрина.
  if (q.preview) {
    const t = pack(q.lang || 'ru');
    const samples = [
      { key: 'award',     text: t.award({ rank: 1, total: 37 }),            image: IMAGES.award },
      { key: 'lastday',   text: t.lastday({ rank: 4, total: 37 }),          image: IMAGES.tournament },
      { key: 'overtaken', text: t.overtaken({ prev: 2, rank: 6 }),          image: IMAGES.tournament },
      { key: 'comeback',  text: t.comeback({ best: '12 480' }),             image: IMAGES.comeback },
      { key: 'join',      text: t.join({ left: timeLeft(t, 172800) }),      image: null },
      { key: 'newweek',   text: t.newweek({ left: timeLeft(t, 64800) }),     image: IMAGES.tournament }
    ].concat(
      t.standing.map((f, i) => ({
        key: 'standing' + (i + 1),
        text: f({ rank: 4, total: 37, left: timeLeft(t, 172800) }),
        image: null
      })),
      t.daily.map((f, i) => ({
        key: 'daily' + (i + 1),
        text: f({ best: '12 480', rank: 4, total: 37 }),
        image: null
      }))
    );

    const out = [];
    for (const s of samples) {
      const r = await send(botToken, String(q.preview), s, t.btn);
      out.push({ key: s.key, status: r.status, error: r.status !== 200 ? (r.body && r.body.description) : undefined });
      await new Promise(r2 => setTimeout(r2, 400));
    }
    return res.status(200).json({ ok: true, preview: String(q.preview), sent: out });
  }

  const started = Date.now();
  const BUDGET_MS = 50000;   // запас до лимита функции
  const CHUNK = 20;
  const PAUSE_MS = 1100;     // держимся ниже лимита Telegram ~30/сек

  const info = getWeekInfo();
  const today = kyivToday();
  const dayIndex = Math.floor(Date.parse(today + 'T00:00:00Z') / 86400000);
  const isLastDay = !info.isAwardDay && info.secondsUntilAward < 86400;

  const subs = (await kv.smembers('notify:subs')) || [];
  if (!subs.length) return res.status(200).json({ ok: true, subscribers: 0, sent: 0 });

  const [board, leaderboard] = await Promise.all([
    kv.get(info.weekKey).then(b => b || []),
    kv.get('leaderboard').then(l => l || [])
  ]);

  const rankOf = new Map();
  board.forEach((p, i) => rankOf.set(String(p.userId), i + 1));
  const bestOf = new Map();
  leaderboard.forEach(e => bestOf.set(String(e.userId), Number(e.score) || 0));

  const report = { sent: 0, skipped: 0, failed: 0, dropped: 0, byKey: {}, leftover: 0 };
  const pending = [];

  for (const id of subs) {
    const [profile, seen, notified, prevRankRaw] = await Promise.all([
      kv.get(`notify:u:${id}`),
      kv.get(`seen:${id}`),
      kv.get(`notified:${id}`),
      kv.get(`rank:${id}`)
    ]);

    const rank = rankOf.get(String(id)) || null;
    const ctx = {
      lang: (profile && profile.lang) || 'en',
      rank,
      prevRank: prevRankRaw ? Number(prevRankRaw) : null,
      total: board.length,
      best: bestOf.get(String(id)) || null,
      isAwardDay: info.isAwardDay,
      isLastDay,
      secondsUntilAward: info.secondsUntilAward,
      secondsUntilNewWeek: info.secondsUntilNewWeek,
      playedToday: seen === today,
      daysSinceSeen: daysBetween(seen, today),
      dayIndex
    };

    // Запоминаем место — завтра по нему поймём, что игрока обошли.
    if (rank && !dryRun) await kv.set(`rank:${id}`, rank, { ex: DAY * 14 });

    // Уже писали сегодня — второй раз не пишем. Заодно защита от того,
    // что Vercel иногда запускает одно и то же расписание дважды.
    if (notified === today) { report.skipped++; continue; }

    const msg = pickMessage(ctx);
    if (!msg) { report.skipped++; continue; }

    pending.push({ id, msg, lang: ctx.lang });
  }

  for (let i = 0; i < pending.length; i += CHUNK) {
    if (Date.now() - started > BUDGET_MS) { report.leftover = pending.length - i; break; }
    const chunk = pending.slice(i, i + CHUNK);

    await Promise.all(chunk.map(async ({ id, msg, lang }) => {
      report.byKey[msg.key] = (report.byKey[msg.key] || 0) + 1;
      if (dryRun) { report.sent++; return; }

      try {
        const r = await send(botToken, id, msg, pack(lang).btn);
        if (r.status === 200) {
          report.sent++;
          await kv.set(`notified:${id}`, today, { ex: DAY * 60 });
        } else if (r.status === 403 || r.status === 400) {
          // Заблокировал бота или не давал разрешения — убираем из рассылки.
          await kv.srem('notify:subs', id);
          report.dropped++;
        } else {
          report.failed++;
        }
      } catch (e) {
        report.failed++;
      }
    }));

    if (i + CHUNK < pending.length) await new Promise(r => setTimeout(r, PAUSE_MS));
  }

  return res.status(200).json({
    ok: true, dryRun, day: today, week: info.weekKey,
    subscribers: subs.length, candidates: pending.length,
    ...report, tookMs: Date.now() - started
  });
}

export default async function handler(req, res) {
  try {
    // Развилка по методу: GET — рассылка (её закрывает CRON_SECRET),
    // POST — действия игрока (их закрывает подпись Telegram).
    // Параметр в пути расписания Vercel не гарантирует, поэтому опираемся
    // на метод и на заголовок Authorization, который Vercel Cron шлёт сам.
    return req.method === 'GET' ? await broadcast(req, res) : await userActions(req, res);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
