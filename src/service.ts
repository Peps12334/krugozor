import type { Answer, Progress } from '../server/db';

type Telegram = {
  initData: string;
  ready: () => void;
  expand: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  openLink?: (url: string) => void;
};

const getTelegram = () => (window as Window & { Telegram?: { WebApp?: Telegram } }).Telegram?.WebApp;
export let telegram = getTelegram();

export async function connectTelegram() {
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
  if (!telegram && !local) {
    await new Promise<void>(resolve => {
      const sdk = document.createElement('script');
      sdk.src = 'https://telegram.org/js/telegram-web-app.js?65';
      const done = () => { window.clearTimeout(timeout); resolve(); };
      const timeout = window.setTimeout(done, 5000);
      sdk.onload = done;
      sdk.onerror = done;
      document.head.append(sdk);
    });
    telegram = getTelegram();
  }
  return telegram;
}

export type Snapshot = Progress & { demo: boolean };

async function request<T>(body?: Omit<Answer, 'correct'>): Promise<T> {
  const headers: Record<string, string> = {
    'X-Time-Zone': Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  };
  if (telegram?.initData) headers['X-Telegram-Init-Data'] = telegram.initData;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/learn', {
    headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), cache: 'no-store',
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || 'Связь прервалась. Попробуйте ещё раз.');
  return result;
}

export const getProgress = () => request<Snapshot>();
export const saveAnswer = (answer: Omit<Answer, 'correct'>) =>
  request<{ answer: Answer; progress: Snapshot }>(answer);
