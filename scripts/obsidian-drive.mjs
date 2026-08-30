/**
 * Стенд живой проверки в самом Obsidian.
 *
 * Юнит-тесты закрывают чистую логику, но §15 требует прогнать чек-лист
 * в реальном приложении. Obsidian — это Electron, поэтому его можно поднять
 * с remote-debugging и выполнять код прямо в рендерере.
 *
 *   1) закрыть Obsidian;
 *   2) /Applications/Obsidian.app/Contents/MacOS/Obsidian --remote-debugging-port=9222
 *   3) node scripts/obsidian-drive.mjs scripts/e2e-helpers.js
 *      node scripts/obsidian-drive.mjs scripts/e2e-checklist.js
 *
 * Плагин должен быть установлен в открытый vault, а «Ограниченный режим» выключен.
 */
import { readFileSync } from 'node:fs';

const PORT = Number(process.env.OBSIDIAN_CDP_PORT ?? 9222);

async function pageSocket() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  /*
   * Окон может быть два: рабочее (`index.html`) и стартовое со списком vault'ов
   * (`starter.html`). В стартовом нет ни `app`, ни плагина, и подключение к нему
   * падает с «app is not defined» — поэтому предпочитаем рабочее.
   */
  const pages = list.filter((x) => x.type === 'page' && x.url.includes('obsidian.md'));
  const windows = pages.filter((x) => x.url.includes('index.html'));
  /*
   * Окон с vault'ами может быть несколько — и рабочий vault человека тоже.
   * Стенд обязан говорить только со своим: `NS_VAULT` (по умолчанию
   * `test-vault`) сверяется с заголовком окна. Если такого окна нет, лучше
   * упасть, чем молча выполнить сценарий в чужом vault.
   */
  const want = process.env.NS_VAULT ?? 'test-vault';
  const target = windows.find((x) => (x.title ?? '').includes(want));
  if (!target) {
    throw new Error(
      `Нет окна Obsidian с vault «${want}». Открыто: ${windows.map((w) => w.title).join(' | ') || '—'}`,
    );
  }
  if (!target) throw new Error('Вкладка Obsidian не найдена — запущен ли он с --remote-debugging-port?');
  return target.webSocketDebuggerUrl;
}

export async function evaluate(expression, { timeout = 300000 } = {}) {
  const ws = new WebSocket(await pageSocket());
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP timeout')), timeout);
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id !== 1) return;
        clearTimeout(timer);
        if (msg.error) return reject(new Error(JSON.stringify(msg.error)));
        const { exceptionDetails, result } = msg.result;
        if (exceptionDetails) {
          return reject(new Error(exceptionDetails.exception?.description ?? JSON.stringify(exceptionDetails)));
        }
        resolve(result.value);
      };
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true, userGesture: true },
        }),
      );
    });
  } finally {
    ws.close();
  }
}

if (process.argv[2]) {
  const code = readFileSync(process.argv[2], 'utf8');
  const value = await evaluate(code);
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}
