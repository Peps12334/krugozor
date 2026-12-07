import express from 'express';
import { loadEnvFile } from 'node:process';
import { createLearnApp, createBotApp } from './http.js';

try { loadEnvFile(); } catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

const app = express();
const port = Number(process.env.PORT ?? '5173');
app.use('/api/learn', createLearnApp());
app.use('/api/bot', createBotApp());
if (process.argv.includes('--dev')) {
  const { createServer } = await import('vite');
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
} else {
  app.use(express.static('dist'));
}
app.listen(port, '127.0.0.1', () => console.log(`Кругозор: http://127.0.0.1:${port}`));
