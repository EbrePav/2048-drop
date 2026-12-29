import { kv } from '@vercel/kv';

// Гемы: все изменения атомарные, чтобы два запроса подряд не затирали друг друга.

export function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

export async function getGems(userId) {
  return Number((await kv.get(`gems:${userId}`)) || 0);
}

export async function addGems(userId, amount) {
  return Number(await kv.incrby(`gems:${userId}`, amount));
}

// Списывает, только если хватает. Иначе возвращает деньги и ok:false.
export async function spendGems(userId, amount) {
  const key = `gems:${userId}`;
  const left = Number(await kv.decrby(key, amount));
  if (left >= 0) return { ok: true, gems: left };
  return { ok: false, gems: Number(await kv.incrby(key, amount)) };
}

export const POWER_COST = { hammer: 100, swap: 100 };

// Цены тем. Внешний вид — в index.html (THEMES), здесь только деньги.
export const THEME_COST = { classic: 0, candy: 150, neon: 300, gold: 500 };

// Гемы за слияния считает клиент, поэтому сервер держит потолок.
export const MERGE_TURN_MAX = 40;
export const MERGE_DAY_MAX = 1000;
export const AD_REWARD = 25;

// Ходы игрока за турнирную неделю: пишет сервер при каждом сохранении партии.
export function turnsKey(weekKey) {
  return `turns:${weekKey}`;
}
