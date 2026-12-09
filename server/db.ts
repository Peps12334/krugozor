import { Pool } from 'pg';
import type { PoolClient } from 'pg';
import { addDays, nextReview } from './calendar.js';
import { lessons } from '../src/lessons.js';
import { stories } from '../src/stories.js';
import type { FinalVerdict } from '../src/review-contract.js';

export type Phase = 'main' | 'apply' | 'scene' | 'review';
export type ChoiceAnswer = { lessonId: string; phase: Phase; round: number; choice: number; correct: boolean };
export type TextAnswer = { lessonId: string; phase: Phase; round: number; text: string; feedback: string; correct: boolean; verdict?: FinalVerdict };
export type Answer = ChoiceAnswer | TextAnswer;
type ScheduledReview = { lessonId: string; due: string; round: number };
type AnswerRow = { choice: number | null; correct: boolean; answer_text: string | null; feedback: string | null; answer_verdict: FinalVerdict | null };

function storedAnswer(lessonId: string, phase: Phase, round: number, row: AnswerRow): Answer | undefined {
  if (row.choice !== null) return { lessonId, phase, round, choice: row.choice, correct: row.correct };
  if (row.answer_text !== null && row.feedback !== null) {
    return {
      lessonId, phase, round, text: row.answer_text, feedback: row.feedback, correct: row.correct,
      ...(row.answer_verdict && { verdict: row.answer_verdict }),
    };
  }
}
export type Progress = {
  day: string;
  lessons: Record<string, { main?: Answer; apply?: Answer; completed: boolean }>;
  stories: Record<string, { answered: number; completed: boolean }>;
  reviews: ScheduledReview[];
  activeStoryReviews: ScheduledReview[];
};

const schema = `
  CREATE TABLE IF NOT EXISTS krugozor_learners (
    id TEXT PRIMARY KEY
  );
  CREATE TABLE IF NOT EXISTS krugozor_answers (
    user_id TEXT NOT NULL REFERENCES krugozor_learners(id),
    lesson_id TEXT NOT NULL,
    phase TEXT NOT NULL CHECK (phase IN ('main', 'apply', 'scene', 'review')),
    round INTEGER NOT NULL,
    choice SMALLINT,
    answer_text TEXT,
    feedback TEXT,
    correct BOOLEAN NOT NULL,
    answered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, lesson_id, phase, round)
  );
  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid = 'krugozor_answers'::regclass
        AND attname = 'answer_verdict' AND NOT attisdropped
    ) THEN
      ALTER TABLE krugozor_answers ADD COLUMN answer_verdict TEXT
        CHECK (answer_verdict IN ('correct', 'alternative', 'incorrect'));
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = 'krugozor_answers'::regclass AND attname = 'choice' AND attnotnull
    ) THEN
      ALTER TABLE krugozor_answers
        ALTER COLUMN choice DROP NOT NULL,
        ADD COLUMN IF NOT EXISTS answer_text TEXT,
        ADD COLUMN IF NOT EXISTS feedback TEXT;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_constraint WHERE conrelid = 'krugozor_answers'::regclass
        AND conname = 'krugozor_answers_phase_check'
        AND position('scene' in pg_get_constraintdef(oid)) = 0
    ) THEN
      ALTER TABLE krugozor_answers DROP CONSTRAINT krugozor_answers_phase_check,
        ADD CONSTRAINT krugozor_answers_phase_check CHECK (phase IN ('main', 'apply', 'scene', 'review'));
    END IF;
  END $$;
  CREATE TABLE IF NOT EXISTS krugozor_progress (
    user_id TEXT NOT NULL REFERENCES krugozor_learners(id),
    lesson_id TEXT NOT NULL,
    completed_on DATE NOT NULL,
    review_due DATE,
    review_anchor DATE NOT NULL,
    review_stage SMALLINT NOT NULL,
    review_round INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, lesson_id)
  );
`;

export class AnswerError extends Error {}

export function createStore(connectionString: string) {
  const pool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 10_000 });
  pool.on('error', () => console.error('Соединение с PostgreSQL закрыто.'));
  let initialized: Promise<void> | undefined;

  function ready() {
    initialized ??= (async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(88271031)');
        await client.query(schema);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    })().catch(error => {
      initialized = undefined;
      throw error;
    });
    return initialized;
  }

  async function progress(user: string, day: string): Promise<Progress> {
    await ready();
    const { rows } = await pool.query<AnswerRow & {
      lesson_id: string; phase: Phase | null; round: number;
      completed: boolean; due: string | null; review_round: number; scene_count: number;
    }>(`
      SELECT a.lesson_id, a.phase, a.round, a.choice, a.correct, a.answer_text, a.feedback, a.answer_verdict,
             false AS completed, NULL AS due, 0 AS review_round, 0 AS scene_count
        FROM krugozor_answers a WHERE a.user_id = $1 AND a.phase IN ('main', 'apply')
      UNION ALL
      SELECT a.lesson_id, 'scene', 0, NULL, false, NULL, NULL, NULL, false, NULL, 0, COUNT(*)::int
        FROM krugozor_answers a WHERE a.user_id = $1 AND a.phase = 'scene'
        GROUP BY a.lesson_id
      UNION ALL
      SELECT p.lesson_id, NULL, 0, NULL, false, NULL, NULL, NULL, true, p.review_due::text, p.review_round, 0
        FROM krugozor_progress p WHERE p.user_id = $1
    `, [user]);

    const result: Progress = { day, lessons: Object.create(null), stories: Object.create(null), reviews: [], activeStoryReviews: [] };
    const known = new Set(lessons.map(lesson => lesson.id));
    const storyIds = new Set(stories.map(story => story.id));
    for (const row of rows) {
      if (storyIds.has(row.lesson_id)) {
        const story = result.stories[row.lesson_id] ??= { answered: 0, completed: false };
        if (row.phase === 'scene') story.answered = row.scene_count;
        if (row.completed) story.completed = true;
      } else if (known.has(row.lesson_id)) {
        const lesson = result.lessons[row.lesson_id] ??= { completed: false };
        if (row.phase === 'main' || row.phase === 'apply') {
          lesson[row.phase] = storedAnswer(row.lesson_id, row.phase, row.round, row);
        }
        if (row.completed) lesson.completed = true;
      } else {
        continue;
      }
      if (row.due) {
        const target = storyIds.has(row.lesson_id) ? result.activeStoryReviews : result.reviews;
        target.push({ lessonId: row.lesson_id, due: row.due, round: row.review_round });
      }
    }
    const byDate = (left: ScheduledReview, right: ScheduledReview) => left.due.localeCompare(right.due) || left.lessonId.localeCompare(right.lessonId);
    result.reviews.sort(byDate);
    result.activeStoryReviews.sort(byDate);
    return result;
  }

  async function reviewState(user: string, lessonId: string, round: number, day: string) {
    await ready();
    const { rows: [row] } = await pool.query<AnswerRow & {
      due: string | null; review_round: number; answered: boolean;
    }>(`
      SELECT p.review_due::text AS due, p.review_round, a.choice, a.correct, a.answer_text, a.feedback, a.answer_verdict,
             a.user_id IS NOT NULL AS answered
      FROM krugozor_progress p
      LEFT JOIN krugozor_answers a ON a.user_id = p.user_id AND a.lesson_id = p.lesson_id
        AND a.phase = 'review' AND a.round = $3
      WHERE p.user_id = $1 AND p.lesson_id = $2
    `, [user, lessonId, round]);
    const saved = row?.answered ? storedAnswer(lessonId, 'review', round, row) : undefined;
    const available = !!row?.due && row.due <= day && row.review_round === round;
    return { saved, available };
  }

  async function questionState(user: string, lessonId: string, phase: Phase, round: number, day: string) {
    if (phase === 'review') return reviewState(user, lessonId, round, day);
    if (phase === 'scene') {
      await ready();
      const { rows: [row] } = await pool.query<AnswerRow & {
        answered: boolean; scene_count: number;
      }>(`
        SELECT a.choice, a.correct, a.answer_text, a.feedback, a.answer_verdict,
               a.user_id IS NOT NULL AS answered, s.scene_count
        FROM (SELECT COUNT(*)::int AS scene_count FROM krugozor_answers
              WHERE user_id = $1 AND lesson_id = $2 AND phase = 'scene') s
        LEFT JOIN krugozor_answers a ON a.user_id = $1 AND a.lesson_id = $2
          AND a.phase = 'scene' AND a.round = $3
      `, [user, lessonId, round]);
      return {
        saved: row.answered ? storedAnswer(lessonId, phase, round, row) : undefined,
        available: row.scene_count === round - 1,
      };
    }
    const snapshot = await progress(user, day);
    const current = snapshot.lessons[lessonId];
    const next = lessons.find(lesson => !snapshot.lessons[lesson.id]?.completed);
    return {
      saved: current?.[phase],
      available: next?.id === lessonId && (phase === 'main' || !!current?.main),
    };
  }

  async function complete(client: PoolClient, user: string, lessonId: string, day: string, correct: boolean) {
    await client.query(`
      INSERT INTO krugozor_progress (user_id, lesson_id, completed_on, review_due, review_anchor, review_stage)
      VALUES ($1, $2, $3, $4, $3, $5)
    `, [user, lessonId, day, addDays(day, correct ? 3 : 1), correct ? 1 : 0]);
  }

  async function write(client: PoolClient, user: string, answer: Answer, day: string): Promise<Answer> {
    const { lessonId, phase, round, correct } = answer;
    await client.query('INSERT INTO krugozor_learners VALUES ($1) ON CONFLICT DO NOTHING', [user]);
    await client.query('SELECT id FROM krugozor_learners WHERE id = $1 FOR UPDATE', [user]);

    const existing = await client.query<AnswerRow>(
      'SELECT choice, correct, answer_text, feedback, answer_verdict FROM krugozor_answers WHERE user_id = $1 AND lesson_id = $2 AND phase = $3 AND round = $4',
      [user, lessonId, phase, round],
    );
    if (existing.rows[0]) {
      const saved = storedAnswer(lessonId, phase, round, existing.rows[0]);
      if (!saved) throw new Error('Invalid stored answer');
      return saved;
    }

    if (phase === 'review') {
      const { rows: [review] } = await client.query<{ due: string | null; anchor: string; stage: number; round: number }>(
        'SELECT review_due::text AS due, review_anchor::text AS anchor, review_stage AS stage, review_round AS round FROM krugozor_progress WHERE user_id = $1 AND lesson_id = $2',
        [user, lessonId],
      );
      if (!review?.due || review.due > day || review.round !== round) {
        throw new AnswerError('Этот вопрос пока недоступен. Обновите список повторений.');
      }
      const next = nextReview(day, correct, review.stage, review.anchor);
      await client.query(`
        UPDATE krugozor_progress SET review_due = $3, review_anchor = $4, review_stage = $5, review_round = review_round + 1
        WHERE user_id = $1 AND lesson_id = $2
      `, [user, lessonId, next.due, next.anchor, next.stage]);
    } else if (phase === 'scene') {
      const story = stories.find(item => item.id === lessonId);
      const { rows: [state] } = await client.query<{ answered: number; all_correct: boolean }>(`
        SELECT COUNT(*)::int AS answered, COALESCE(bool_and(correct), true) AS all_correct
        FROM krugozor_answers WHERE user_id = $1 AND lesson_id = $2 AND phase = 'scene'
      `, [user, lessonId]);
      if (!story?.scenes[round - 1] || state.answered !== round - 1) {
        throw new AnswerError('Сначала завершите предыдущую сцену истории.');
      }
      if (round === story.scenes.length) await complete(client, user, lessonId, day, state.all_correct && correct);
    } else {
      const completed = await client.query<{ lesson_id: string }>(
        'SELECT lesson_id FROM krugozor_progress WHERE user_id = $1', [user],
      );
      const done = new Set(completed.rows.map(row => row.lesson_id));
      if (lessons.find(lesson => !done.has(lesson.id))?.id !== lessonId) {
        throw new AnswerError('Сначала завершите предыдущий урок.');
      }
      if (phase === 'apply') {
        const { rows: [main] } = await client.query<{ correct: boolean }>(
          "SELECT correct FROM krugozor_answers WHERE user_id = $1 AND lesson_id = $2 AND phase = 'main' AND round = 0",
          [user, lessonId],
        );
        if (!main) throw new AnswerError('Сначала ответьте на первый вопрос.');
        await complete(client, user, lessonId, day, main.correct && correct);
      }
    }

    await client.query(`
      INSERT INTO krugozor_answers (user_id, lesson_id, phase, round, choice, correct, answer_text, feedback, answer_verdict)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    `, [user, lessonId, phase, round, 'choice' in answer ? answer.choice : null,
      correct, 'text' in answer ? answer.text : null, 'feedback' in answer ? answer.feedback : null,
      'verdict' in answer ? answer.verdict ?? null : null]);
    return answer;
  }

  async function answer(user: string, input: Answer, day: string) {
    await ready();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const saved = await write(client, user, input, day);
      await client.query('COMMIT');
      return saved;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  return { progress, answer, reviewState, questionState, close: () => pool.end() };
}
