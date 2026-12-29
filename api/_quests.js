// Задания дня. Набор одинаков для всех и меняется в полночь UTC,
// как и ежедневный бонус.
//
//   throws  — сделать N бросков за день
//   big     — слить 3+ кубика разом N раз
//   combo3  — цепочка из 3+ слияний N раз
//   tile    — собрать кубик value N раз
//   points  — набрать N очков за день (по всем партиям)
//   chest   — сундук: выполнить все три задания и сделать N бросков

const VOLUME = [
  { id: 'v100', type: 'throws', goal: 100, reward: 10 },
  { id: 'v150', type: 'throws', goal: 150, reward: 15 },
  { id: 'v120', type: 'throws', goal: 120, reward: 12 }
];
const SKILL = [
  { id: 's_big', type: 'big', goal: 10, reward: 15 },
  { id: 's_c3', type: 'combo3', goal: 8, reward: 15 }
];
const BUILD = [
  { id: 'b256', type: 'tile', value: 256, goal: 2, reward: 25 },
  { id: 'bpts', type: 'points', goal: 6000, reward: 25 },
  { id: 'b512', type: 'tile', value: 512, goal: 1, reward: 25 }
];
const CHEST = { id: 'chest', type: 'chest', goal: 300, reward: 50 };

export function questsForDay(day) {
  const n = Math.floor(Date.parse(day + 'T00:00:00Z') / 86400000);
  return [
    VOLUME[n % VOLUME.length],
    SKILL[n % SKILL.length],
    BUILD[n % BUILD.length],
    CHEST
  ];
}
