/**
 * ULID: 26 символов Crockford base32, лексикографически сортируемый по времени.
 * §4.2 — `ns-uid`, чтобы переименования и перемещения не рвали внутренние ссылки.
 *
 * Реализация своя, без зависимостей и без node-крипто: на мобилке доступен
 * только `globalThis.crypto`, и то не всегда — для таких случаев есть фолбэк.
 */

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32, без I L O U
const TIME_LEN = 10;
const RANDOM_LEN = 16;

function randomByte(): number {
  const c: Crypto | undefined = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.getRandomValues === 'function') {
    const buf = new Uint8Array(1);
    c.getRandomValues(buf);
    return buf[0];
  }
  return Math.floor(Math.random() * 256);
}

function encodeTime(now: number): string {
  let time = now;
  let out = '';
  for (let i = TIME_LEN - 1; i >= 0; i--) {
    const mod = time % 32;
    out = ENCODING[mod] + out;
    time = (time - mod) / 32;
  }
  return out;
}

function encodeRandom(): string {
  let out = '';
  for (let i = 0; i < RANDOM_LEN; i++) out += ENCODING[randomByte() % 32];
  return out;
}

let lastTime = 0;
let lastRandom = '';

/** Монотонный ULID: два вызова в одну миллисекунду всё равно дают возрастающие значения. */
export function ulid(now: number = Date.now()): string {
  if (now === lastTime && lastRandom !== '') {
    lastRandom = incrementBase32(lastRandom);
  } else {
    lastTime = now;
    lastRandom = encodeRandom();
  }
  return encodeTime(now) + lastRandom;
}

function incrementBase32(str: string): string {
  const chars = str.split('');
  for (let i = chars.length - 1; i >= 0; i--) {
    const idx = ENCODING.indexOf(chars[i]);
    if (idx < 31) {
      chars[i] = ENCODING[idx + 1];
      return chars.join('');
    }
    chars[i] = ENCODING[0];
  }
  // Переполнение (2^80 значений в одну миллисекунду) — не бывает, но не падаем.
  return encodeRandom();
}

export function isUlid(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== TIME_LEN + RANDOM_LEN) return false;
  for (const ch of value) if (!ENCODING.includes(ch)) return false;
  return true;
}
