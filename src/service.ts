import type { Answer, ChoiceAnswer, Phase, Progress } from '../server/db';
import type { ReviewAssessment } from './review-contract';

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

async function request<T>(init: RequestInit = {}, query = ''): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Time-Zone', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  if (telegram?.initData) headers.set('X-Telegram-Init-Data', telegram.initData);
  const response = await fetch('/api/learn' + query, { ...init, headers, cache: 'no-store' });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || 'Связь прервалась. Попробуйте ещё раз.');
  return result;
}

function postJson<T>(body: object) {
  return request<T>({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

export const getProgress = () => request<Snapshot>();
export const saveAnswer = (answer: Omit<ChoiceAnswer, 'correct'>) =>
  postJson<{ answer: Answer; progress: Snapshot }>(answer);

export const checkAnswer = (lessonId: string, phase: Phase, round: number, text: string) =>
  postJson<ReviewAssessment & { progress?: Snapshot }>({ lessonId, phase, round, text });

export function transcribeAnswer(lessonId: string, phase: Phase, round: number, audio: Blob, signal: AbortSignal) {
  const params = new URLSearchParams({ operation: 'transcribe', lessonId, phase, round: String(round) });
  return request<{ text: string }>({ method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: audio, signal }, '?' + params);
}
