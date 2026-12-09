import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { loadEnvFile } from 'node:process';
import { localDay } from '../server/calendar';
import { createStore, AnswerError } from '../server/db';
import { createBotApp } from '../server/http';
import { validateInitData } from '../server/telegram';
import { stories } from '../src/stories';

try { loadEnvFile(); } catch { /* CI can supply the environment directly. */ }

test('Telegram initData принимает документированный HMAC и отклоняет изменения', () => {
  const token = '123:example';
  const now = Date.parse('2026-12-07T16:00:00Z');
  const params = new URLSearchParams({
    user: '{"id":4294967399,"first_name":"Артём"}',
    auth_date: String(now / 1000),
    signature: 'field-from-telegram',
  });
  const sign = (p: URLSearchParams) => {
    const data = [...p].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join('\n');
    return createHmac('sha256', createHmac('sha256', 'WebAppData').update(token).digest()).update(data).digest('hex');
  };
  params.set('hash', sign(params));
  const raw = params.toString();
  assert.equal(validateInitData(raw, token, now), '4294967399');
  assert.equal(validateInitData(raw.replace('7399', '7400'), token, now), null);
  assert.equal(validateInitData(raw, token, now + 86_401_000), null);
  assert.equal(validateInitData(raw + '&auth_date=0', token, now), null);
  assert.equal(validateInitData(raw, '123:other', now), null);
});

test('расписание использует местную календарную дату', () => {
  const now = new Date('2026-12-07T22:30:00Z');
  assert.equal(localDay(now, 'Europe/Moscow'), '2026-12-08');
  assert.equal(localDay(now, 'America/Los_Angeles'), '2026-12-07');
});

test('PostgreSQL сохраняет первый ответ и завершает урок один раз при конкурентных запросах', async () => {
  assert.ok(process.env.DATABASE_URL, 'Set DATABASE_URL for the integration test');
  const db = createStore(process.env.DATABASE_URL);
  const learner = `test:${randomUUID()}`;
  const base = { lessonId: 'printing', round: 0 };
  const day = '2026-12-07';
  try {
    await assert.rejects(db.answer(learner, { ...base, phase: 'apply', choice: 2, correct: true }, day), AnswerError);
    const results = await Promise.all([
      db.answer(learner, { ...base, phase: 'main', choice: 1, correct: true }, day),
      db.answer(learner, { ...base, phase: 'main', choice: 0, correct: false }, day),
    ]);
    assert.deepEqual(results[0], results[1]);
    const apply = { ...base, phase: 'apply', text: 'Текст разослали в другие города', feedback: 'Верно.', correct: true } as const;
    const applyResults = await Promise.all([
      db.answer(learner, apply, day),
      db.answer(learner, { ...base, phase: 'apply', choice: 2, correct: true }, day),
    ]);
    assert.deepEqual(applyResults[0], applyResults[1]);
    const progress = await db.progress(learner, day);
    assert.equal(progress.lessons.printing.completed, true);
    assert.deepEqual(progress.lessons.printing.apply, applyResults[0]);
    assert.equal(progress.reviews.length, 1);
    const current = progress.reviews[0];
    const review = { ...base, round: current.round, phase: 'review', choice: 0, correct: true } as const;
    await assert.rejects(db.answer(learner, review, day), AnswerError);
    await Promise.all([db.answer(learner, review, current.due), db.answer(learner, review, current.due)]);
    assert.equal((await db.progress(learner, current.due)).reviews[0].round, 2);
    const legacy = await db.reviewState(learner, base.lessonId, 1, current.due);
    assert.deepEqual(legacy.saved, review);
    const next = (await db.progress(learner, current.due)).reviews[0];
    const textReview = { lessonId: base.lessonId, round: next.round, phase: 'review', text: 'Один набор на тираж.',
      feedback: 'Верно, форму используют много раз.', correct: true } as const;
    const freeResults = await Promise.all([
      db.answer(learner, textReview, next.due),
      db.answer(learner, { ...textReview, text: 'Ошибочный вариант', feedback: 'Попробуйте ещё раз.', correct: false }, next.due),
    ]);
    assert.deepEqual(freeResults[0], freeResults[1]);
    assert.deepEqual((await db.reviewState(learner, base.lessonId, next.round, next.due)).saved, freeResults[0]);
    const reopened = createStore(process.env.DATABASE_URL);
    try {
      assert.equal((await reopened.progress(learner, current.due)).lessons.printing.completed, true);
    } finally { await reopened.close(); }
  } finally { await db.close(); }
});

test('истории хранят независимый прогресс и назначают повторение только после последней сцены', async () => {
  const db = createStore(process.env.DATABASE_URL!);
  const learner = `test:${randomUUID()}`;
  const day = '2026-12-09';
  const [photo, cold] = stories;
  const first = { lessonId: photo.id, phase: 'scene', round: 1, text: 'Сетка для переноса пропорций', feedback: 'Подходит.',
    correct: true, verdict: 'alternative' } as const;
  const next = { ...first, round: 2 };
  try {
    assert.equal((await db.questionState(learner, photo.id, 'scene', 2, day)).available, false);
    await assert.rejects(db.answer(learner, next, day), AnswerError);
    await db.answer(learner, { ...first, lessonId: cold.id }, day);
    for (let round = 1; round < photo.scenes.length; round++) {
      await db.answer(learner, { ...first, round }, day);
    }
    const before = await db.progress(learner, day);
    assert.deepEqual(before.stories[photo.id], { answered: photo.scenes.length - 1, completed: false });
    assert.deepEqual(before.stories[cold.id], { answered: 1, completed: false });
    assert.equal(before.activeStoryReviews.length, 0);
    const last = { ...first, round: photo.scenes.length };
    const final = await Promise.all([db.answer(learner, last, day), db.answer(learner, { ...last, text: 'дубль' }, day)]);
    assert.deepEqual(final[0], final[1]);
    await assert.rejects(db.answer(learner, { ...last, round: photo.scenes.length + 1 }, day), AnswerError);
    const after = await db.progress(learner, day);
    assert.deepEqual(after.stories[photo.id], { answered: photo.scenes.length, completed: true });
    assert.deepEqual(after.activeStoryReviews, [{ lessonId: photo.id, round: 1, due: '2026-12-12' }]);
    const reopened = createStore(process.env.DATABASE_URL!);
    try {
      assert.deepEqual((await reopened.questionState(learner, photo.id, 'scene', 1, day)).saved, first);
    } finally { await reopened.close(); }
    assert.deepEqual(after.reviews, []);
  } finally { await db.close(); }
});

test('webhook /start возвращает кнопку Telegram после проверки секрета', async () => {
  process.env.BOT_TOKEN = '123:example';
  process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret';
  process.env.PUBLIC_APP_URL = 'https://example.com/';
  const sent: { method: string; payload: object }[] = [];
  const server = createBotApp(async (_token, method, payload) => { sent.push({ method, payload }); }).listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}`;
    const body = JSON.stringify({ message: { chat: { id: 12, type: 'private' }, text: '/start' } });
    const post = (value: string) => fetch(url, { method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': value,
    }, body });
    assert.equal((await post('incorrect')).status, 403);
    assert.equal((await post('test-secret')).status, 200);
    assert.deepEqual(sent, [{
      method: 'sendMessage', payload: {
        chat_id: 12,
        text: 'Привет! В Кругозоре можно за пять минут узнать, как изобретения меняли привычную жизнь.',
        reply_markup: { inline_keyboard: [[{ text: 'Открыть Кругозор', web_app: { url: 'https://example.com/' } }]] },
      },
    }]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
