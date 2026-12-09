import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReviewProvider, ReviewProviderError } from '../server/review-provider';
import { lessons } from '../src/lessons';
import { stories } from '../src/stories';

test('Cloudflare Whisper получает аудио, а DeepSeek — только вопрос, критерий и текст', async (t) => {
  const account = 'a'.repeat(32);
  for (const [name, value] of Object.entries({
    CLOUDFLARE_ACCOUNT_ID: account,
    CLOUDFLARE_API_TOKEN: 'test-whisper-token',
    BAZAARLINK_API_KEY: 'test-deepseek-token',
  })) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    process.env[name] = value;
  }
  let checks = 0;
  const root = `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/`;
  const provider = createReviewProvider(async (url, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(init?.redirect, 'error');
    const body = JSON.parse(String(init?.body));
    if (url === root + '@cf/openai/whisper-large-v3-turbo') {
      assert.equal(headers.get('Authorization'), 'Bearer test-whisper-token');
      assert.equal(body.language, 'ru');
      assert.equal(body.task, 'transcribe');
      assert.deepEqual(Buffer.from(body.audio, 'base64'), Buffer.from([0, 0, 0, 1]));
      return Response.json({ success: true, result: { text: ' Использовать станок ' } });
    }
    assert.equal(url, 'https://api.bazaarlink.ai/v1/chat/completions');
    assert.equal(headers.get('Authorization'), 'Bearer test-deepseek-token');
    assert.equal(headers.get('X-Free-Fallback'), 'false');
    assert.equal(body.model, 'deepseek/deepseek-flash-free');
    assert.deepEqual(JSON.parse(body.messages[1].content), {
      question: lessons[0].review.prompt, criterion: lessons[0].review.criterion, answer: 'Использовать станок',
    });
    assert.equal('audio' in body, false);
    assert.equal(body.response_format.type, 'json_object');
    checks++;
    if (checks === 2) return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
    if (checks === 3) return new Response(null, { status: 429 });
    if (checks === 4) return new Response(null, { status: 402 });
    return Response.json({ choices: [{
      finish_reason: 'stop',
      message: { content: '{"verdict":"clarify","feedback":"Как именно вы подготовите форму?"}' },
    }] });
  });

  assert.equal(lessons.length, 8);
  assert.ok(lessons.every(lesson => [lesson.main, lesson.apply, lesson.review].every(question => question.criterion.length > 10)));
  const text = await provider.transcribe(new Uint8Array([0, 0, 0, 1]), 'audio/wav');
  assert.equal(text, 'Использовать станок');
  const { prompt, criterion } = lessons[0].review;
  assert.deepEqual(await provider.assess(prompt, criterion, text), {
    verdict: 'clarify', feedback: 'Как именно вы подготовите форму?',
  });
  await assert.rejects(provider.assess(prompt, criterion, text), ReviewProviderError);
  await assert.rejects(provider.assess(prompt, criterion, text), /лимита запросов/);
  await assert.rejects(provider.assess(prompt, criterion, text), /лимита запросов/);
  process.env.BAZAARLINK_API_KEY = '';
  await assert.rejects(provider.assess(prompt, criterion, text), /не подключён/);
  assert.equal(checks, 4);
});

test('DeepSeek получает исторический ориентир и может вернуть статус альтернативы', async (t) => {
  const previous = process.env.BAZAARLINK_API_KEY;
  process.env.BAZAARLINK_API_KEY = 'test-deepseek-token';
  t.after(() => {
    if (previous === undefined) delete process.env.BAZAARLINK_API_KEY;
    else process.env.BAZAARLINK_API_KEY = previous;
  });
  const scene = stories[0].scenes[0];
  const approach = scene.options[scene.correct];
  const provider = createReviewProvider(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.match(body.messages[0].content, /другой работоспособный способ/);
    assert.deepEqual(JSON.parse(body.messages[1].content), {
      question: scene.prompt, criterion: scene.criterion, answer: 'Использовать сетку', historicalApproach: approach,
    });
    return Response.json({ choices: [{
      finish_reason: 'stop',
      message: { content: '{"verdict":"alternative","feedback":"Сетка помогает перенести пропорции по частям."}' },
    }] });
  });
  assert.deepEqual(await provider.assess(scene.prompt, scene.criterion, 'Использовать сетку', approach), {
    verdict: 'alternative', feedback: 'Сетка помогает перенести пропорции по частям.',
  });
});
