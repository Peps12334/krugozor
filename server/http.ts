import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { lessons } from '../src/lessons.js';
import { AnswerError, createStore } from './db.js';
import type { Phase } from './db.js';
import { localDay } from './calendar.js';
import { botRequest, sameSecret, validateInitData } from './telegram.js';

const demoCookie = 'krugozor_demo';
const demoId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const timeZonePattern = /^[A-Za-z0-9_+/-]{1,80}$/;
type Store = ReturnType<typeof createStore>;
let store: Store | undefined;

function defaultStore() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL отсутствует.');
  store ??= createStore(url);
  return store;
}

export function createLearnApp(options: { store?: Store; now?: () => Date } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4kb' }));
  app.use(async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'POST'].includes(req.method)) {
      res.set('Allow', 'GET, POST').status(405).end();
      return;
    }
    const now = options.now?.() ?? new Date();
    const raw = req.get('x-telegram-init-data');
    const demo = process.env.DEMO_MODE === '1' && process.env.VERCEL !== '1';
    let user: string;

    if (raw !== undefined) {
      const id = validateInitData(raw, process.env.BOT_TOKEN ?? '', now.getTime());
      if (!id) {
        res.status(401).json({ error: 'Сессия Telegram недействительна. Откройте Кругозор заново через бота.' });
        return;
      }
      user = `tg:${id}`;
    } else if (demo) {
      const cookie = (req.get('cookie') ?? '').split(';').map(part => part.trim())
        .find(part => part.startsWith(`${demoCookie}=`))?.slice(demoCookie.length + 1);
      if (req.method === 'POST' && (!cookie || !demoId.test(cookie))) {
        res.status(401).json({ error: 'Обновите страницу для запуска демо.' });
        return;
      }
      const id = cookie && demoId.test(cookie) ? cookie : randomUUID();
      if (id !== cookie) res.cookie(demoCookie, id, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 365 * 86_400_000 });
      user = `demo:${id}`;
    } else {
      res.status(401).json({ error: 'Откройте Кругозор из Telegram через кнопку бота.' });
      return;
    }

    const zone = req.get('x-time-zone') ?? '';
    const day = localDay(now, timeZonePattern.test(zone) ? zone : 'UTC');
    try {
      const database = options.store ?? defaultStore();
      if (req.method === 'GET') {
        res.json({ ...(await database.progress(user, day)), demo: user.startsWith('demo:') });
        return;
      }
      const { lessonId, phase, round, choice } = req.body ?? {};
      const lesson = lessons.find(item => item.id === lessonId);
      const isPhase = (value: unknown): value is Phase => value === 'main' || value === 'apply' || value === 'review';
      if (!lesson || !isPhase(phase) || !Number.isInteger(round) || round > 2_147_483_646 ||
          (phase === 'review' ? round < 1 : round !== 0) ||
          !Number.isInteger(choice) || choice < 0 || choice >= lesson[phase].options.length) {
        res.status(400).json({ error: 'Выберите один из вариантов ответа.' });
        return;
      }
      const saved = await database.answer(user, { lessonId, phase, round, choice, correct: lesson[phase].correct === choice }, day);
      res.json({ answer: saved, progress: { ...(await database.progress(user, day)), demo: user.startsWith('demo:') } });
    } catch (error) {
      if (error instanceof AnswerError) {
        res.status(409).json({ error: error.message });
        return;
      }
      console.error('Ошибка сохранения прогресса:', error instanceof Error ? error.name : 'Unknown');
      res.status(503).json({ error: 'Прогресс пока недоступен. Попробуйте ещё раз.' });
    }
  });
  app.use((_: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(400).json({ error: 'Не удалось прочитать ответ.' });
  });
  return app;
}

export function createBotApp(send = botRequest) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));
  app.use(async (req: Request, res: Response) => {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST').status(405).end();
      return;
    }
    const { BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret, PUBLIC_APP_URL: url } = process.env;
    if (!token || !secret || !url?.startsWith('https://')) {
      res.sendStatus(503);
      return;
    }
    if (!sameSecret(req.get('x-telegram-bot-api-secret-token') ?? '', secret)) {
      res.sendStatus(403);
      return;
    }
    const message = req.body?.message;
    if (message?.chat?.type !== 'private' || !Number.isSafeInteger(message.chat.id)
        || typeof message.text !== 'string' || !/^\/start(?:\s|$)/.test(message.text)) {
      res.sendStatus(200);
      return;
    }
    try {
      await send(token, 'sendMessage', {
        chat_id: message.chat.id,
        text: 'Привет! В Кругозоре можно за пять минут узнать, как изобретения меняли привычную жизнь.',
        reply_markup: { inline_keyboard: [[{ text: 'Открыть Кругозор', web_app: { url } }]] },
      });
      res.sendStatus(200);
    } catch {
      res.sendStatus(502);
    }
  });
  return app;
}
