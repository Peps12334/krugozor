import { expect, test } from '@playwright/test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { loadEnvFile } from 'node:process';
import { createStore } from '../server/db';
import { createLearnApp } from '../server/http';
import { ReviewProviderError } from '../server/review-provider';
import type { ReviewProvider } from '../server/review-provider';
import { stories } from '../src/stories';
import type { Scene } from '../src/stories';

try { loadEnvFile(); } catch { /* CI can supply the environment directly. */ }

test.use({
  launchOptions: { args: process.env.REVIEW_TEST_REAL_MIC === '1' ? [] : ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

test('три истории, свободные решения, возобновление и повторение', async ({ page, context }) => {
  const database = createStore(process.env.DATABASE_URL!);
  process.env.DEMO_MODE = '1';
  const [photo, cold, books] = stories;
  let now = new Date('2026-12-09T12:00:00Z');
  let transcriptions = 0;
  let assessments = 0;
  const provider: ReviewProvider = {
    async transcribe(audio, mime) {
      expect(mime).toBe('audio/wav');
      expect(Buffer.from(audio).toString('ascii', 0, 4)).toBe('RIFF');
      if (++transcriptions === 2) throw new ReviewProviderError('Не удалось расшифровать запись.');
      return 'Сделать специальное устройство';
    },
    async assess(prompt, criterion, answer, historicalApproach) {
      assessments++;
      if (answer === 'симуляция сбоя проверки') throw new ReviewProviderError('Сервис временно недоступен.');
      if (prompt.includes(photo.scenes[0].prompt)) {
        expect(prompt).toContain(photo.scenes[0].lead);
        expect(criterion).toBe(photo.scenes[0].criterion);
        expect(historicalApproach).toBe(photo.scenes[0].options[0]);
        if (answer === 'Сделать специальное устройство') return { verdict: 'clarify', feedback: 'Как оно будет переносить изображение?' };
        if (answer === 'Проецировать изображение на бумагу') return { verdict: 'correct', feedback: 'Проекция поможет обвести контуры.' };
        if (answer === 'Нанять другого художника') return { verdict: 'incorrect', feedback: 'Перспективу по-прежнему придётся строить вручную.' };
        if (answer === 'Обводить здания на прозрачной рамке') return { verdict: 'alternative', feedback: 'Рамка помогает перенести видимые контуры.' };
        expect(answer).toBe('Перенести пропорции с помощью сетки');
        return { verdict: 'alternative', feedback: 'Сетка помогает переносить детали по квадратам и сохранять пропорции.' };
      } else {
        expect(prompt).toBe(photo.review.prompt);
        expect(criterion).toBe(photo.review.criterion);
        expect(answer).toBe('Снимать по датчику движения и сохранять фотографии на карту памяти');
      }
      return { verdict: 'correct', feedback: 'Верно, это решает задачу.' };
    },
  };
  const app = express();
  app.use('/api/learn', createLearnApp({ store: database, now: () => now, reviewProvider: provider }));
  app.use(express.static('dist'));
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    const state = async () => (await page.request.get(origin + '/api/learn', { headers: { 'X-Time-Zone': 'Europe/Moscow' } })).json();
    const voice = page.getByRole('button', { name: 'Ответить голосом' });
    const written = page.getByRole('button', { name: 'Написать ответ' });
    const editor = page.getByRole('textbox', { name: 'Ваш ответ' });
    const check = page.getByRole('button', { name: 'Проверить' });
    const next = page.getByRole('button', { name: 'Следующая сцена' });
    const fallback = page.getByText('Выбрать вариант ответа', { exact: true });
    const storyCard = (title: string) => page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: title }) });

    async function sceneIsVisible(scene: Scene, round: number) {
      await expect(page.getByText(`Сцена ${round} из 8`)).toBeVisible();
      await expect(page.getByText(scene.setting, { exact: true })).toBeVisible();
      await expect(page.getByText(scene.title, { exact: true })).toBeVisible();
      await expect(page.getByText(scene.lead, { exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: scene.prompt, exact: true })).toBeVisible();
      await expect(voice).toBeVisible();
      await expect(written).toBeVisible();
    }

    async function choose(scene: Scene, choice = scene.correct) {
      await fallback.click();
      await page.getByRole('button', { name: scene.options[choice], exact: true }).click();
      await expect(page.getByText(scene.explanation, { exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Источник' })).toHaveAttribute('href', scene.source);
    }

    async function record() {
      const upload = page.waitForRequest(request => request.url().includes('operation=transcribe'));
      await voice.click();
      await expect(page.getByRole('status')).toContainText('Идёт запись');
      await expect(page.locator('html')).toHaveAttribute('data-recorded-chunk', 'yes');
      await page.getByRole('button', { name: 'Остановить' }).click();
      return new URL((await upload).url()).searchParams;
    }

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
    await context.grantPermissions(['microphone'], { origin });
    await page.goto(origin);
    await expect(page.getByRole('heading', { name: photo.title })).toBeVisible();
    await expect.poll(() => page.locator('.hero-art img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    for (const [width, height] of [[390, 480], [768, 900], [1440, 900], [375, 667]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.documentElement.style.setProperty('--tg-content-safe-area-inset-bottom', '34px'));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const action = await page.getByRole('button', { name: 'Начать' }).boundingBox();
      const dock = await page.getByRole('navigation').boundingBox();
      expect(action!.y + action!.height).toBeLessThan(dock!.y);
    }
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Начать' })).toBeFocused();
    await page.keyboard.press('Enter');
    await sceneIsVisible(photo.scenes[0], 1);

    const locked = await page.request.post(origin + '/api/learn', { data: { phase: 'scene', lessonId: photo.id, round: 2, text: 'Пропустить первую сцену' } });
    expect(locked.status()).toBe(409);
    expect(assessments).toBe(0);
    const audio = await record();
    expect(audio.get('phase')).toBe('scene');
    expect(audio.get('round')).toBe('1');
    await expect(editor).toHaveValue('Сделать специальное устройство');
    await check.click();
    await expect(page.getByRole('status')).toContainText('Нужно уточнить');
    expect((await state()).stories[photo.id]).toBeUndefined();
    await editor.fill('симуляция сбоя проверки');
    await check.click();
    await expect(page.getByRole('alert')).toContainText('временно недоступен');
    expect((await state()).activeStoryReviews).toHaveLength(0);
    await editor.fill('Перенести пропорции с помощью сетки');
    await check.click();
    await expect(page.getByText(photo.scenes[0].explanation, { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Разумное альтернативное решение' })).toBeVisible();
    await expect(page.getByText('Сетка помогает переносить детали по квадратам и сохранять пропорции.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Как это было' })).toBeVisible();
    const replay = await page.request.post(origin + '/api/learn', { data: { phase: 'scene', lessonId: photo.id, round: 1, text: 'Очень другой ответ' } });
    expect((await replay.json()).verdict).toBe('alternative');
    expect(assessments).toBe(3);

    await page.reload();
    await page.getByRole('button', { name: 'Темы' }).click();
    await expect(page.getByRole('listitem')).toHaveCount(3);
    await storyCard(cold.title).getByRole('button', { name: 'Начать' }).click();
    await sceneIsVisible(cold.scenes[0], 1);
    expect((await record()).get('lessonId')).toBe(cold.id);
    await expect(page.getByRole('alert')).toContainText('Можно написать ответ здесь.');
    await expect(editor).toBeVisible();
    await choose(cold.scenes[0], (cold.scenes[0].correct + 1) % 3);
    await expect(page.getByRole('heading', { name: 'Решение не подходит' })).toBeVisible();
    for (const [index, scene] of cold.scenes.entries()) {
      if (index === 0) continue;
      await next.click();
      await sceneIsVisible(scene, index + 1);
      await choose(scene);
    }
    await page.getByRole('button', { name: 'К итогам' }).click();
    await expect(page.getByRole('heading', { name: 'История пройдена' })).toBeVisible();
    await expect(page.getByText('Вернёмся к этой идее 10 декабря.')).toBeVisible();
    await page.getByRole('button', { name: 'К историям' }).click();
    await storyCard(photo.title).getByRole('button', { name: 'Продолжить' }).click();
    for (const [index, scene] of photo.scenes.entries()) {
      if (index === 0) continue;
      if (index > 1) await next.click();
      await sceneIsVisible(scene, index + 1);
      await choose(scene);
    }
    await page.getByRole('button', { name: 'К итогам' }).click();
    await expect(page.getByText('Вернёмся к этой идее 12 декабря.')).toBeVisible();

    await page.getByRole('button', { name: 'К историям' }).click();
    await storyCard(books.title).getByRole('button', { name: 'Начать' }).click();
    for (const [index, scene] of books.scenes.entries()) {
      if (index > 0) await next.click();
      await sceneIsVisible(scene, index + 1);
      await choose(scene);
    }
    await page.getByRole('button', { name: 'К итогам' }).click();
    await expect(page.getByText('Вернёмся к этой идее 12 декабря.')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Все истории пройдены' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Повторить' })).toHaveCount(0);
    now = new Date('2026-12-12T12:00:00Z');
    await page.reload();
    await expect(page.getByText('3 вопроса на сегодня')).toBeVisible();
    await page.getByRole('button', { name: 'Прогресс', exact: true }).click();
    await page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Повторить' }) })
      .filter({ hasText: photo.title }).getByRole('button', { name: 'Повторить' }).click();
    await expect(page.getByRole('heading', { name: photo.review.prompt })).toBeVisible();
    await expect(voice).toBeVisible();
    await written.click();
    await editor.fill('Снимать по датчику движения и сохранять фотографии на карту памяти');
    await check.click();
    await page.getByRole('button', { name: 'Готово' }).click();
    await expect(page.getByText('Вернёмся к этой идее 16 декабря.')).toBeVisible();
    expect((await state()).activeStoryReviews).toContainEqual({ lessonId: photo.id, due: '2026-12-16', round: 2 });
    expect((await state()).reviews).toEqual([]);

    for (const [text, verdict] of [
      ['Проецировать изображение на бумагу', 'correct'],
      ['Обводить здания на прозрачной рамке', 'alternative'],
      ['Нанять другого художника', 'incorrect'],
    ]) {
      const session = await fetch(origin + '/api/learn');
      const cookie = session.headers.getSetCookie()[0].split(';')[0];
      const response = await fetch(origin + '/api/learn', { method: 'POST',
        headers: { cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ phase: 'scene', lessonId: photo.id, round: 1, text }),
      });
      expect(response.status).toBe(200);
      expect((await response.json()).verdict).toBe(verdict);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await database.close();
  }
});
