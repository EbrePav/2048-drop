// Логика турнирной недели. Общая для /api/tournament и /api/cron-notify —
// чтобы расписание не разъехалось между эндпоинтами.
// Турнир идёт Пн–Сб, воскресенье — день награждения.
// Ключ: tournament:YYYY-WNN (ISO-неделя соревнования Пн-Сб)

export function getWeekInfo(date = new Date()) {
  const day = date.getUTCDay(); // 0=Вс, 1=Пн ... 6=Сб
  const isAwardDay = day === 0;

  const ref = isAwardDay
    ? new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - 1))
    : date;

  const refDay = ref.getUTCDay();
  const daysFromMon = refDay === 0 ? 6 : refDay - 1;
  const monday = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate() - daysFromMon));

  const jan4 = new Date(Date.UTC(monday.getUTCFullYear(), 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const jan4Mon = new Date(jan4.getTime() - (jan4Day - 1) * 86400000);
  const weekNum = Math.round((monday - jan4Mon) / (7 * 86400000)) + 1;
  const weekKey = `tournament:${monday.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;

  const nextMonday = new Date(monday.getTime() + 7 * 86400000);
  const submissionsClose = new Date(monday.getTime() + 6 * 86400000);

  const now = date.getTime();
  const secondsUntilAward = Math.max(0, Math.floor((submissionsClose.getTime() - now) / 1000));
  const secondsUntilNewWeek = Math.max(0, Math.floor((nextMonday.getTime() - now) / 1000));

  return {
    weekKey,
    weekNum,
    isAwardDay,
    acceptingSubmissions: !isAwardDay,
    secondsUntilAward,
    secondsUntilNewWeek,
    mondayIso: monday.toISOString(),
    saturdayIso: new Date(monday.getTime() + 5 * 86400000).toISOString()
  };
}

// Дата в киевском часовом поясе как YYYY-MM-DD.
// Через Intl, чтобы переход на зимнее время не сбивал счётчик дней.
export function kyivToday(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(d);
}

export function daysBetween(isoDayA, isoDayB) {
  if (!isoDayA || !isoDayB) return Infinity;
  const a = Date.parse(isoDayA + 'T00:00:00Z');
  const b = Date.parse(isoDayB + 'T00:00:00Z');
  if (Number.isNaN(a) || Number.isNaN(b)) return Infinity;
  return Math.round(Math.abs(b - a) / 86400000);
}

// Неделя, по итогам которой сейчас выдаются призы.
// В воскресенье это только что закрывшаяся неделя; в будни — предыдущая,
// чтобы победитель успел забрать подарок в течение следующей недели.
export function getAwardWeekInfo(date = new Date()) {
  const info = getWeekInfo(date);
  if (info.isAwardDay) return info;
  const prevSunday = new Date(Date.parse(info.mondayIso) - 86400000);
  return getWeekInfo(prevSunday);
}

export function getAwardWeekKey(date = new Date()) {
  return getAwardWeekInfo(date).weekKey;
}

// До какого момента победитель может забрать приз: день награждения плюс
// следующая неделя. Дальше место занимают победители новой недели.
export function getClaimDeadline(date = new Date()) {
  const aw = getAwardWeekInfo(date);
  return new Date(Date.parse(aw.mondayIso) + 13 * 86400000);
}
