import { expect, test } from '@playwright/test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { loadEnvFile } from 'node:process';
import { createStore } from '../server/db';
import { createLearnApp } from '../server/http';
import { ReviewProviderError } from '../server/review-provider';
import type { ReviewProvider } from '../server/review-provider';
import { lessons } from '../src/lessons';

try { loadEnvFile(); } catch { /* CI can supply the environment directly. */ }

test.use({
  launchOptions: { args: process.env.REVIEW_TEST_REAL_MIC === '1' ? [] : ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

test('голос и текст во всех уроках и повторениях, сохранение расписания', async ({ page, context }) => {
  const database = createStore(process.env.DATABASE_URL!);
  process.env.DEMO_MODE = '1';
  let now = new Date('2026-12-07T12:00:00Z');
  let recordings = 0;
  let checks = 0;
  const provider: ReviewProvider = {
    async transcribe(audio, mime) {
      expect(audio.byteLength).toBeGreaterThan(0);
      expect(mime).toBe('audio/wav');
      expect(Buffer.from(audio).toString('ascii', 0, 4)).toBe('RIFF');
      if (++recordings === 1) return 'Набор делали только раз';
      if (recordings === 2) throw new ReviewProviderError('Не удалось расшифровать запись.');
      return 'Использовать станок';
    },
    async assess(question, criterion, answer) {
      const lessonQuestion = lessons.flatMap(lesson => [lesson.main, lesson.apply]).find(item => item.prompt === question);
      if (lessonQuestion) {
        expect(criterion).toBe(lessonQuestion.criterion);
        if (answer === 'Напечатали книги') return { verdict: 'clarify', feedback: 'Кто смог прочитать эти книги?' };
        expect(answer).toBe(question === lessons[0].main.prompt
          ? 'Форму набирали только раз, затем печатали все экземпляры'
          : lessonQuestion.options[lessonQuestion.correct]);
        return { verdict: 'correct', feedback: 'Ключевая мысль передана верно.' };
      }
      checks++;
      if (answer === 'симуляция сбоя проверки') throw new ReviewProviderError('Сервис временно недоступен.');
      if (question.includes('50 афиш')) {
        expect(criterion).toContain('оттиск');
        if (answer === 'Использовать станок') return { verdict: 'clarify', feedback: 'Как именно вы подготовите форму?' };
        if (answer === 'Для каждой копии набираем буквы заново') return { verdict: 'incorrect', feedback: 'Форму готовят один раз на тираж.' };
        expect(answer).toBe('Собираем буквы один раз, потом печатаем весь тираж');
        return { verdict: 'correct', feedback: 'Да, один набор годится для всего тиража.' };
      }
      expect(criterion).toContain('стандарту времени');
      expect(answer).toBe('Оба вокзала ведут записи по одному времени');
      return { verdict: 'correct', feedback: 'Общее время позволяет сравнивать записи.' };
    },
  };
  const app = express();
  app.use('/api/learn', createLearnApp({ store: database, now: () => now, reviewProvider: provider }));
  app.use(express.static('dist'));
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;

    await page.route('https://telegram.org/**', route => route.abort());
    await page.addInitScript(() => {
      const NativeRecorder = MediaRecorder;
      window.MediaRecorder = class extends NativeRecorder {
        constructor(...args: ConstructorParameters<typeof NativeRecorder>) {
          super(...args);
          delete document.documentElement.dataset.recordedChunk;
          this.addEventListener('dataavailable', event => {
            if (event.data.size) document.documentElement.dataset.recordedChunk = 'yes';
          });
        }
      };
    });
    const origin = `http://127.0.0.1:${port}`;
    await context.grantPermissions(['microphone'], { origin });
    await page.goto(origin);
    await expect(page.getByRole('heading', { name: 'Сегодня.' })).toBeVisible();
    await expect(page.locator('.hero-art img')).toHaveJSProperty('complete', true);
    expect(await page.locator('.hero-art img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

    const initialAction = await page.getByRole('button', { name: 'Начать' }).boundingBox();
    const initialDock = await page.getByRole('navigation').boundingBox();
    expect(initialAction!.y + initialAction!.height).toBeLessThan(initialDock!.y);
    const standardViewport = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 480 });
    await page.evaluate(() => document.documentElement.style.setProperty('--tg-content-safe-area-inset-bottom', '34px'));
    const compactAction = await page.getByRole('button', { name: 'Начать' }).boundingBox();
    const compactDock = await page.locator('.dock').boundingBox();
    expect(compactAction!.y + compactAction!.height).toBeLessThan(compactDock!.y);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Начать' })).toBeFocused();
    await page.keyboard.press('Enter');
    await page.setViewportSize(standardViewport);
    await page.evaluate(() => document.documentElement.style.removeProperty('--tg-content-safe-area-inset-bottom'));
    const voice = page.getByRole('button', { name: 'Ответить голосом' });
    const written = page.getByRole('button', { name: 'Написать ответ' });
    const editor = page.getByRole('textbox', { name: 'Ваш ответ' });
    const check = page.getByRole('button', { name: 'Проверить' });
    async function record(label = 'Ответить голосом') {
      const transcript = page.waitForRequest(request => request.url().includes('operation=transcribe'));
      await page.getByRole('button', { name: label }).click();
      await expect(page.getByRole('status')).toContainText('Идёт запись');
      await expect(page.locator('html')).toHaveAttribute('data-recorded-chunk', 'yes');
      await page.getByRole('button', { name: 'Остановить' }).click();
      return new URL((await transcript).url()).searchParams;
    }
    await expect(written).toBeVisible();
    const recording = await record();
    expect(recording.get('phase')).toBe('main');
    expect(recording.get('round')).toBe('0');
    await expect(editor).toHaveValue('Набор делали только раз');
    await editor.fill('Форму набирали только раз, затем печатали все экземпляры');
    await check.click();
    await expect(page.getByRole('heading', { name: 'Верно!' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Источник' })).toHaveAttribute('href', /^https:/);
    await page.getByRole('button', { name: 'Следующий вопрос' }).click();

    await page.reload();
    await page.getByRole('button', { name: 'Темы' }).click();
    await page.getByRole('button', { name: 'Продолжить' }).click();
    await expect(page.getByText('Вопрос 2 из 2')).toBeVisible();
    await expect(voice).toBeVisible();
    await written.click();
    await editor.fill('Напечатали книги');
    await check.click();
    await expect(page.getByRole('status')).toContainText('Нужно уточнить');
    const snapshot = await (await page.request.get(origin + '/api/learn')).json();
    expect(snapshot.lessons.printing.apply).toBeUndefined();
    expect(snapshot.reviews).toHaveLength(0);
    await editor.fill(lessons[0].apply.options[lessons[0].apply.correct]);
    await check.click();
    await page.getByRole('button', { name: 'К итогам' }).click();
    await expect(page.getByRole('heading', { name: 'Урок завершён' })).toBeVisible();
    await expect(page.getByText('Вернёмся к этой идее 10 декабря.')).toBeVisible();
    await page.getByRole('main').evaluate(main => main.scrollTo(0, main.scrollHeight));
    const nav = await page.getByRole('navigation').boundingBox();
    const action = await page.getByRole('button', { name: 'На главную' }).boundingBox();
    expect(action!.y + action!.height).toBeLessThan(nav!.y);

    await page.reload();
    await expect(page.getByText('1 из 8 пройдено')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Повторить' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Темы' }).click();
    await expect(page.getByRole('listitem')).toHaveCount(8);
    await page.getByRole('button', { name: 'Прогресс' }).click();
    await expect(page.getByText('10 декабря')).toBeVisible();
    await page.getByText('Как хранятся данные', { exact: true }).click();
    await expect(page.getByText(/идентификатор браузера в cookie/)).toBeVisible();

    now = new Date('2026-12-10T12:00:00Z');
    await page.reload();
    await expect(page.getByText('1 вопрос на сегодня')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Начать', exact: true })).toBeEnabled();

    await page.getByRole('button', { name: 'Начать', exact: true }).click();
    await expect(voice).toBeVisible();
    await expect(written).toBeVisible();
    await page.getByText('Выбрать вариант ответа', { exact: true }).click();
    await page.getByRole('button', { name: /совпадать с местным полуднем/ }).click();
    await expect(page.getByRole('heading', { name: 'Вот как это работает' })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Продолжить' }).click();
    await expect(page.getByText('Вопрос 2 из 2')).toBeVisible();
    await expect(voice).toBeVisible();
    await expect(written).toBeVisible();
    await page.getByText('Выбрать вариант ответа', { exact: true }).click();
    await page.getByRole('button', { name: /по одной шкале/ }).click();
    await page.getByRole('button', { name: 'К итогам' }).click();
    await expect(page.getByText('Вернёмся к этой идее 11 декабря.')).toBeVisible();
    await page.getByRole('button', { name: 'На главную' }).click();

    await page.getByRole('button', { name: 'Повторить' }).click();
    await expect(page.getByRole('heading', { name: /50 афиш/ })).toBeVisible();
    await expect(page.locator('.answer')).toHaveCount(0);
    expect((await record()).get('phase')).toBe('review');
    await expect(page.getByRole('alert')).toContainText('Можно написать ответ здесь.');
    await expect(page.getByRole('textbox', { name: 'Ваш ответ' })).toBeVisible();
    await record();
    await expect(editor).toHaveValue('Использовать станок');
    await record('Записать заново');
    await expect(editor).toHaveValue('Использовать станок');
    await page.getByRole('button', { name: 'Проверить' }).click();
    await expect(page.getByRole('status')).toContainText('Нужно уточнить');
    await expect(page.getByText('Разбор и источник')).toHaveCount(0);
    const due = async () => (await (await page.request.get(origin + '/api/learn', { headers: { 'X-Time-Zone': 'Europe/Moscow' } })).json()).reviews;
    expect(await due()).toContainEqual({ lessonId: 'printing', due: '2026-12-10', round: 1 });
    await editor.fill('симуляция сбоя проверки');
    await page.getByRole('button', { name: 'Проверить' }).click();
    await expect(page.getByRole('alert')).toContainText('временно недоступен');
    expect(await due()).toContainEqual({ lessonId: 'printing', due: '2026-12-10', round: 1 });
    await editor.fill('Собираем буквы один раз, потом печатаем весь тираж');
    await page.getByRole('button', { name: 'Проверить' }).click();
    await expect(page.getByRole('heading', { name: 'Верно!' })).toBeVisible();
    await page.getByText('Разбор и источник', { exact: true }).click();
    await expect(page.getByRole('link', { name: 'Источник' })).toBeVisible();
    await page.getByRole('button', { name: 'Готово' }).click();
    await expect(page.getByText('Вернёмся к этой идее 14 декабря.')).toBeVisible();
    const replay = await page.request.post(origin + '/api/learn', { data: {
      phase: 'review', lessonId: 'printing', round: 1, text: 'Другой ответ при повторной отправке',
    } });
    expect((await replay.json()).verdict).toBe('correct');
    expect(checks).toBe(3);
    expect(recordings).toBe(4);

    now = new Date('2026-12-11T12:00:00Z');
    await page.reload();
    await page.getByRole('button', { name: 'Повторить' }).click();
    await expect(page.getByRole('heading', { name: /два вокзала/i })).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true, value: () => Promise.reject(new DOMException('Denied in test', 'NotAllowedError')),
      });
    });
    await page.getByRole('button', { name: 'Ответить голосом' }).click();
    await expect(page.getByRole('alert')).toContainText('Доступ к микрофону не предоставлен');
    await editor.fill('Оба вокзала ведут записи по одному времени');
    await page.getByRole('button', { name: 'Проверить' }).click();
    await expect(page.getByRole('heading', { name: 'Верно!' })).toBeVisible();

    now = new Date('2026-12-14T12:00:00Z');
    await page.reload();
    await expect(page.getByText('2 вопроса на сегодня')).toBeVisible();
    await page.getByRole('button', { name: 'Прогресс' }).click();
    const printing = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Повторить' }) }).filter({ hasText: 'Печатный станок' });
    await printing.getByRole('button', { name: 'Повторить' }).click();
    await page.getByRole('button', { name: 'Написать ответ' }).click();
    await editor.fill('Для каждой копии набираем буквы заново');
    await page.getByRole('button', { name: 'Проверить' }).click();
    await expect(page.getByRole('heading', { name: 'Есть ошибка' })).toBeVisible();
    await page.getByRole('button', { name: 'Готово' }).click();
    await expect(page.getByText('Вернёмся к этой идее 15 декабря.')).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Прогресс' }).click();
    await expect(page.getByText('15 декабря')).toBeVisible();

    await page.getByRole('button', { name: 'Темы' }).click();
    for (const lesson of lessons.slice(2)) {
      await page.getByRole('listitem').filter({ hasText: lesson.title }).getByRole('button', { name: 'Начать' }).click();
      for (const [question, next] of [[lesson.main, 'Следующий вопрос'], [lesson.apply, 'К итогам']] as const) {
        await expect(page.getByRole('heading', { name: question.prompt, exact: true })).toBeVisible();
        await expect(voice).toBeVisible();
        await written.click();
        await editor.fill(question.options[question.correct]);
        await check.click();
        await page.getByRole('button', { name: next }).click();
      }
      await expect(page.getByRole('heading', { name: 'Урок завершён' })).toBeVisible();
      await page.getByRole('button', { name: 'Назад' }).click();
    }
    await expect(page.getByText('Пройден', { exact: true })).toHaveCount(8);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await database.close();
  }
});
