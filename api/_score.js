// Очки — это суммы слитых кубиков, поэтому всегда целые и чётные.
export function isPlausibleScore(score) {
  return Number.isSafeInteger(score) && score >= 0 && score % 2 === 0 && score <= 100000000;
}

// В симуляции сильная партия даёт до ~100 очков за ход. Запас взят с головой,
// чтобы честный игрок сюда не попал.
export function looksSuspicious(score, turns) {
  return Number(score) > 2000 && Number(score) > turns * 500;
}
