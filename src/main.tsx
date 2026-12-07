import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/manrope';
import '@fontsource/lora/500.css';
import './style.css';
import { App } from './App';
import { connectTelegram } from './service';

async function mount() {
  const telegram = await connectTelegram();
  telegram?.ready();
  if (telegram?.initData) {
    telegram.expand();
    telegram.setHeaderColor?.('#f7f5ef');
    telegram.setBackgroundColor?.('#f7f5ef');
  }
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
}

void mount();
