import { expect, test } from '@playwright/test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { loadEnvFile } from 'node:process';
import { createStore } from '../server/db';
import { createLearnApp } from '../server/http';

try { loadEnvFile(); } catch { /* CI can supply the environment directly. */ }

test('урок, восстановление ответа и прогресса, повторение через 1, 3 и 7 дней', async ({ page }) => {
  const database = createStore(process.env.DATABASE_URL!);
  process.env.DEMO_MODE = '1';
  let now = new Date('2026-12-07T12:00:00Z');
  const app = express();
  app.use('/api/learn', createLearnApp({ store: database, now: () => now }));
  app.use(express.static('dist'));
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;

    await page.route('https://telegram.org/**', route => route.abort());
    await page.goto(`http://127.0.0.1:${port}`);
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
    await page.getByRole('button', { name: /каждую страницу набирают один раз/i }).click();
    await expect(page.getByRole('heading', { name: 'Верно!' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Источник' })).toHaveAttribute('href', /^https:/);
    await page.getByRole('button', { name: 'Следующий вопрос' }).click();

    await page.reload();
    await page.getByRole('button', { name: 'Продолжить' }).click();
    await expect(page.getByText('Вопрос 2 из 2')).toBeVisible();
    await page.getByRole('button', { name: /один и тот же текст/i }).click();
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
    await page.getByRole('button', { name: /совпадать с местным полуднем/ }).click();
    await expect(page.getByRole('heading', { name: 'Вот как это работает' })).toBeVisible();
    await page.getByRole('button', { name: 'Следующий вопрос' }).click();
    await page.getByRole('button', { name: /по одной шкале/ }).click();
    await page.getByRole('button', { name: 'К итогам' }).click();
    await expect(page.getByText('Вернёмся к этой идее 11 декабря.')).toBeVisible();
    await page.getByRole('button', { name: 'На главную' }).click();

    await page.getByRole('button', { name: 'Повторить' }).click();
    await expect(page.getByRole('heading', { name: /50 афиш/ })).toBeVisible();
    await page.getByRole('button', { name: /сделать 50 оттисков/ }).click();
    await page.getByRole('button', { name: 'Готово' }).click();
    await expect(page.getByText('Вернёмся к этой идее 14 декабря.')).toBeVisible();

    now = new Date('2026-12-11T12:00:00Z');
    await page.reload();
    await page.getByRole('button', { name: 'Повторить' }).click();
    await expect(page.getByRole('heading', { name: /два вокзала/i })).toBeVisible();

    now = new Date('2026-12-14T12:00:00Z');
    await page.reload();
    await expect(page.getByText('2 вопроса на сегодня')).toBeVisible();
    await page.getByRole('button', { name: 'Прогресс' }).click();
    const printing = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Повторить' }) }).filter({ hasText: 'Печатный станок' });
    await printing.getByRole('button', { name: 'Повторить' }).click();
    await page.getByRole('button', { name: /сделать 50 оттисков/ }).click();
    await page.getByRole('button', { name: 'Готово' }).click();
    await expect(page.getByText('Все повторения этой идеи пройдены.')).toBeVisible();
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await database.close();
  }
});
