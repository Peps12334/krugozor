import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export function validateInitData(raw: string, token: string, now = Date.now()) {
  if (!raw || raw.length > 10_000 || !token) return null;
  const params = new URLSearchParams(raw);
  if (new Set(params.keys()).size !== params.size) return null;
  const hash = params.get('hash') ?? '';
  if (!/^[a-f0-9]{64}$/i.test(hash)) return null;
  params.delete('hash');
  params.sort();
  const data = [...params].map(([key, value]) => `${key}=${value}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const expected = createHmac('sha256', secret).update(data).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return null;
  const timestamp = params.get('auth_date') ?? '';
  if (!/^\d{1,12}$/.test(timestamp)) return null;
  const age = Math.floor(now / 1000) - Number(timestamp);
  if (age < -60 || age > 86_400) return null;
  try {
    const user = JSON.parse(params.get('user') ?? 'null');
    return Number.isSafeInteger(user?.id) && user.id > 0 ? String(user.id) : null;
  } catch {
    return null;
  }
}

export function sameSecret(left: string, right: string) {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

export async function botRequest(token: string, method: string, payload: object) {
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();
    if (response.ok && data.ok) return;
    throw new Error(`Telegram ${method}: HTTP ${response.status}`);
  } catch {
    throw new Error(`Ошибка запроса Telegram (${method}).`);
  }
}
