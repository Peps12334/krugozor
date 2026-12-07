import { loadEnvFile } from 'node:process';
import { botRequest } from './telegram.js';

try { loadEnvFile(); } catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

const { BOT_TOKEN: token, PUBLIC_APP_URL: appUrl, TELEGRAM_WEBHOOK_SECRET: secret } = process.env;
if (!token || !appUrl || !secret || !/^[a-zA-Z0-9_-]{1,256}$/.test(secret)) {
  throw new Error('Укажите BOT_TOKEN, PUBLIC_APP_URL и TELEGRAM_WEBHOOK_SECRET в окружении.');
}
const url = new URL(appUrl);
if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Нужен публичный HTTPS-адрес.');
await botRequest(token, 'setWebhook', {
  url: new URL('/api/bot', url).href, secret_token: secret, allowed_updates: ['message'],
});
await botRequest(token, 'setMyCommands', { commands: [{ command: 'start', description: 'Открыть Кругозор' }] });
console.log('Webhook и команда /start настроены.');
