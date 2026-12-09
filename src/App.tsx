import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, ArrowUpRight, BarChart3, BookOpen, Check,
  ChevronRight, Clock3, Compass, Landmark, LockKeyhole, RotateCcw, X,
} from 'lucide-react';
import { lessons, routeTitle } from './lessons';
import type { Lesson } from './lessons';
import type { Answer, Phase, Progress } from '../server/db';
import { QuestionReply } from './QuestionReply';
import type { ReviewAssessment } from './review-contract';
import { checkAnswer, getProgress, saveAnswer, telegram } from './service';
import type { Snapshot } from './service';

const tabs = [
  { id: 'today', label: 'Сегодня', icon: Compass },
  { id: 'topics', label: 'Темы', icon: BookOpen },
  { id: 'progress', label: 'Прогресс', icon: BarChart3 },
] as const;
type Tab = typeof tabs[number]['id'];
type Activity = { lesson: Lesson; phase: Phase; round: number; answer?: Answer; assessment?: ReviewAssessment; result?: boolean };

const formatDay = (day: string) => new Intl.DateTimeFormat('ru', {
  day: 'numeric', month: 'long', timeZone: 'UTC',
}).format(new Date(day));
const numeral = (count: number) => String(count).padStart(2, '0');
const questionCount = (count: number) => `${count} ${count === 1 ? 'вопрос' : count < 5 ? 'вопроса' : 'вопросов'}`;
const errorMessage = (error: unknown) =>
  error instanceof Error && error.name !== 'TypeError' ? error.message : 'Связь прервалась. Попробуйте ещё раз.';

function LessonThumbnail({ lesson }: { lesson: Lesson }) {
  return <img className="lesson-thumbnail" src={`/${lesson.illustration.file}.webp`} alt="" loading="lazy" />;
}

function RouteMeter({ count }: { count: number }) {
  return <div className="meter" role="progressbar" aria-label="Пройдено уроков" aria-valuemin={0} aria-valuemax={lessons.length} aria-valuenow={count}>
    {lessons.map((lesson, index) => <span key={lesson.id} className={index < count ? 'filled' : ''} />)}
  </div>;
}

function ReviewCard({ due, onStart }: { due: number; onStart: () => void }) {
  return <section className="review-strip">
    <span className="tile-icon"><RotateCcw size={22} aria-hidden /></span>
    <div><h2>Пора повторить</h2><p>{questionCount(due)} на сегодня</p></div>
    <button className="button secondary" onClick={onStart}>Повторить <ArrowRight size={17} aria-hidden /></button>
  </section>;
}

function QuestionSource({ url }: { url: string }) {
  return <a href={url} target="_blank" rel="noreferrer" onClick={event => {
    if (telegram?.initData && telegram.openLink) {
      event.preventDefault();
      telegram.openLink(url);
    }
  }}>Источник <ArrowUpRight size={15} aria-hidden /></a>;
}

export function App() {
  const [tab, setTab] = useState<Tab>('today');
  const [progress, setProgress] = useState<Snapshot>();
  const [activity, setActivity] = useState<Activity>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const pageRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const feedbackRef = useRef<HTMLHeadingElement>(null);
  const revision = useRef(0);

  async function refresh() {
    const current = revision.current;
    try {
      const result = await getProgress();
      if (current === revision.current) {
        setProgress(result);
        setError('');
      }
    } catch (problem) {
      if (current === revision.current) setError(errorMessage(problem));
    }
  }

  useEffect(() => {
    void refresh();
    const update = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', update);
    const timer = window.setInterval(update, 60_000);
    return () => {
      revision.current++;
      document.removeEventListener('visibilitychange', update);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    pageRef.current?.scrollTo(0, 0);
    if (activity) titleRef.current?.focus({ preventScroll: true });
  }, [tab, activity?.lesson.id, activity?.phase, activity?.result]);

  useEffect(() => {
    if ((activity?.answer || activity?.assessment?.verdict === 'correct' || activity?.assessment?.verdict === 'incorrect') && !activity.result) feedbackRef.current?.focus();
  }, [activity?.answer, activity?.assessment, activity?.result]);

  const completed = lessons.filter(lesson => progress?.lessons[lesson.id]?.completed);
  const next = lessons.find(lesson => !progress?.lessons[lesson.id]?.completed);
  const due = progress?.reviews.filter(item => item.due <= progress.day) ?? [];

  function navigate(destination: Tab) {
    if (pending) return;
    setError('');
    setActivity(undefined);
    setTab(destination);
    pageRef.current?.scrollTo(0, 0);
    void refresh();
  }

  function start(lesson: Lesson) {
    const main = progress?.lessons[lesson.id]?.main;
    setError('');
    setActivity({ lesson, phase: main ? 'apply' : 'main', round: 0 });
  }

  function startReview(item = due[0]) {
    const lesson = lessons.find(lesson => lesson.id === item?.lessonId);
    if (!lesson) return;
    setError('');
    setActivity({ lesson, phase: 'review', round: item.round });
  }

  async function submit(choice: number) {
    if (!activity || activity.phase === 'review' || activity.answer || pending) return;
    revision.current++;
    setPending(true);
    setError('');
    try {
      const response = await saveAnswer({ lessonId: activity.lesson.id, phase: activity.phase, round: activity.round, choice });
      revision.current++;
      setActivity({ ...activity, answer: response.answer, assessment: undefined });
      setProgress(response.progress);
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setPending(false);
    }
  }

  async function submitText(text: string) {
    if (!activity || activity.answer || pending) return;
    revision.current++;
    setPending(true);
    setError('');
    try {
      const { progress: updated, ...assessment } = await checkAnswer(activity.lesson.id, activity.phase, activity.round, text);
      revision.current++;
      setActivity({ ...activity, assessment });
      if (updated) setProgress(updated);
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setPending(false);
    }
  }

  const question = activity?.lesson[activity.phase];
  const savedReview = progress?.reviews.find(review => review.lessonId === activity?.lesson.id);
  const isReview = activity?.phase === 'review';
  const savedAnswer = activity?.answer;
  const choiceAnswer = savedAnswer && 'choice' in savedAnswer ? savedAnswer : undefined;
  const assessment = activity?.assessment;
  const finalAssessment = assessment?.verdict === 'clarify' ? undefined : assessment;
  const answered = !!(savedAnswer || finalAssessment);
  const correct = savedAnswer?.correct ?? finalAssessment?.verdict === 'correct';
  const feedback = savedAnswer && 'feedback' in savedAnswer ? savedAnswer.feedback : finalAssessment?.feedback;

  return <>
    <header className="masthead">
      <div className="frame header-inner">
        <button className="brand" aria-label="Кругозор — Сегодня" onClick={() => navigate('today')} disabled={pending}>
          <span className="brand-mark"><Compass size={23} strokeWidth={1.8} aria-hidden /></span>
          Кругозор<span className="brand-dot">.</span>
        </button>
        {progress && <span className="date"><span aria-hidden />{formatDay(progress.day)}</span>}
      </div>
    </header>

    <main className="page-scroll" ref={pageRef}>
    <div className={`frame main ${activity ? 'activity' : ''}`}>
      {!progress ? <section className="state-box" aria-live="polite">
        <h1>{error ? 'Не удалось открыть Кругозор' : 'Загружаем Кругозор…'}</h1>
        {error && <><p role="alert">{error}</p><button className="button primary" onClick={refresh}>Попробовать ещё раз</button></>}
      </section> : activity && question ? <>
        <button className="text-button back" onClick={() => navigate(tab)} disabled={pending}><ArrowLeft size={17} aria-hidden /> Назад</button>
        {activity.result ? <section className="result panel">
          <span className="result-mark">{isReview ? <RotateCcw aria-hidden /> : <Check aria-hidden />}</span>
          <div className="eyebrow">{isReview ? 'Повторение' : 'Итог урока'}</div>
          <h1 ref={titleRef} tabIndex={-1}>{isReview ? activity.assessment?.verdict === 'correct' ? 'Идею освежили' : 'Эту идею ещё повторим' : 'Урок завершён'}</h1>
          <p className="takeaway">{activity.lesson.takeaway}</p>
          {!isReview && <div className="result-progress"><p>Пройдено <strong>{completed.length} из {lessons.length}</strong></p><RouteMeter count={completed.length} /></div>}
          <p className="schedule"><Clock3 size={18} aria-hidden /> {savedReview ? `Вернёмся к этой идее ${formatDay(savedReview.due)}.` : 'Все повторения этой идеи пройдены.'}</p>
          <div className="actions">
            {isReview && due.length > 0 && <button className="button primary" onClick={() => startReview()}>Следующее повторение <ArrowRight size={18} aria-hidden /></button>}
            <button className={`button ${isReview && due.length ? 'secondary' : 'primary'}`} onClick={() => navigate('today')}>На главную <ArrowRight size={18} aria-hidden /></button>
          </div>
        </section> : <section className="question-panel">
          <div className="question-meta">
            <span className="eyebrow">{isReview ? 'Повторение' : activity.phase === 'main' ? 'Главный вопрос' : 'Применяем идею'}</span>
            <span>{isReview ? activity.lesson.title : `Вопрос ${activity.phase === 'main' ? '1' : '2'} из 2`}</span>
          </div>
          {!isReview && <div className="question-line" aria-hidden><span /><span className={activity.phase === 'apply' ? 'filled' : ''} /></div>}
          <h1 ref={titleRef} tabIndex={-1}>{question.prompt}</h1>
          {!answered && <QuestionReply key={`${activity.lesson.id}:${activity.phase}:${activity.round}`}
            lessonId={activity.lesson.id} phase={activity.phase} round={activity.round}
            pending={pending} clarification={activity.assessment} onCheck={submitText} />}
          {!isReview && (!answered || choiceAnswer) && <details className="choice-fallback" open={choiceAnswer ? true : undefined}>
            <summary>Выбрать вариант ответа</summary>
            <div className="answers" aria-label="Варианты ответа">
              {question.options.map((option, index) => {
                const right = !!choiceAnswer && question.correct === index;
                const wrong = choiceAnswer?.choice === index && !right;
                return <button key={option} disabled={pending || answered} className={`answer ${right ? 'right' : wrong ? 'wrong' : ''}`} onClick={() => submit(index)}>
                  <span className="option-letter" aria-hidden>{['А', 'Б', 'В', 'Г'][index]}</span>
                  {option}
                  {right && <Check size={20} aria-label="Правильный вариант" />}
                  {wrong && <X size={20} aria-label="Вы выбрали этот вариант" />}
                </button>;
              })}
            </div>
          </details>}
          {error && <p className="error" role="alert">{error}</p>}
          {answered && <section className="feedback" aria-label="Объяснение">
            <h2 tabIndex={-1} ref={feedbackRef}>{correct ? 'Верно!' : choiceAnswer ? 'Вот как это работает' : 'Есть ошибка'}</h2>
            {feedback && feedback !== question.explanation && <p>{feedback}</p>}
            {isReview ? <details className="review-explanation">
              <summary>Разбор и источник</summary>
              <p>{question.explanation}</p>
              <QuestionSource url={question.source ?? activity.lesson.source} />
            </details> : <>
              <p>{question.explanation}</p>
              <QuestionSource url={question.source ?? activity.lesson.source} />
            </>}
            <button className="button primary" onClick={() => setActivity(activity.phase === 'main'
              ? { lesson: activity.lesson, phase: 'apply', round: 0 }
              : { ...activity, result: true })}>
              {isReview ? 'Готово' : activity.phase === 'main' ? 'Следующий вопрос' : 'К итогам'} <ArrowRight size={18} aria-hidden />
            </button>
          </section>}
        </section>}
      </> : <>
        {error && <p className="error" role="alert">{error} <button className="text-button" onClick={refresh}>Обновить</button></p>}
        {tab === 'today' && <>
          <div className="page-intro today-intro"><h1>Сегодня<span>.</span></h1></div>
          {next ? <article className="hero">
            <div className="hero-content">
              <div className="hero-meta"><span className="eyebrow">Вопрос дня</span><span className="duration"><Clock3 size={15} aria-hidden /> 5 минут</span></div>
              <h2>{next.main.prompt}</h2>
              <button className="button primary" onClick={() => start(next)}>{progress.lessons[next.id]?.main ? 'Продолжить' : 'Начать'} <ArrowRight size={20} aria-hidden /></button>
            </div>
            <figure className={`hero-art ${next.id === 'printing' ? 'hero-art-engraving' : ''}`}>
              <img src={`/${next.illustration.file}.webp`} alt="" />
              <figcaption className="image-caption"><strong>{next.illustration.caption}</strong><span>{next.era}</span></figcaption>
            </figure>
          </article> : <section className="state-box panel"><h2>Маршрут пройден</h2><p>Все восемь уроков позади. Возвращайся к идеям, когда придёт время повторения.</p><button className="button secondary" onClick={() => navigate('progress')}>Посмотреть прогресс <ArrowRight size={18} aria-hidden /></button></section>}
          {due.length > 0 && <ReviewCard due={due.length} onStart={() => startReview()} />}
          <section className="route-block">
            <div className="section-title"><h2>Твой маршрут</h2><button className="text-button" onClick={() => navigate('topics')}>Все уроки <ArrowUpRight size={16} aria-hidden /></button></div>
            <button className="route-card" onClick={() => navigate('topics')}>
              <span className="tile-icon"><Landmark size={26} strokeWidth={1.7} aria-hidden /></span>
              <div className="route-info"><strong>{routeTitle}</strong><span>История · {lessons.length} уроков</span></div>
              <div className="route-status"><span>{completed.length} из {lessons.length} пройдено</span><RouteMeter count={completed.length} /></div>
              <ChevronRight className="route-arrow" size={20} aria-hidden />
            </button>
          </section>
        </>}
        {tab === 'topics' && <>
          <div className="page-intro"><div className="eyebrow"><span className="line" /> История</div><h1>Темы<span>.</span></h1><p>Маршрут из восьми уроков, от печатного станка до веба.</p></div>
          <section className="panel content-panel">
            <div className="section-title"><h2>{routeTitle}</h2><span className="muted nowrap">{completed.length} из {lessons.length}</span></div>
            <RouteMeter count={completed.length} />
            <ol className="lesson-list">
              {lessons.map((lesson, index) => {
                const done = progress.lessons[lesson.id]?.completed;
                const current = next?.id === lesson.id;
                return <li key={lesson.id}><span className="list-number">{numeral(index + 1)}</span><LessonThumbnail lesson={lesson} />
                  <span className="lesson-name"><strong>{lesson.title}</strong><span>{lesson.era}</span></span>
                  {done ? <span className="finished"><Check size={17} aria-hidden /> Пройден</span> : current
                    ? <button className="button secondary" onClick={() => start(lesson)}>{progress.lessons[lesson.id]?.main ? 'Продолжить' : 'Начать'} <ArrowRight size={16} aria-hidden /></button>
                    : <span className="locked" aria-label="Откроется после предыдущего урока" title="Откроется после предыдущего урока"><LockKeyhole size={17} aria-hidden /></span>}
                </li>;
              })}
            </ol>
          </section>
        </>}
        {tab === 'progress' && <>
          <div className="page-intro"><div className="eyebrow"><span className="line" /> {completed.length} из {lessons.length} уроков</div><h1>Прогресс<span>.</span></h1><p>Пройденные уроки и расписание повторений.</p></div>
          <section className="panel content-panel">
            <h2>Повторения</h2>
            <ReviewList progress={progress} onStart={startReview} />
          </section>
          <section className="panel content-panel spaced">
            <h2>Пройденные уроки</h2>
            <RouteMeter count={completed.length} />
            {completed.length ? <ul className="lesson-list completed-list">{completed.map(lesson =>
              <li key={lesson.id}><LessonThumbnail lesson={lesson} /><span className="lesson-name"><strong>{lesson.title}</strong><span>{lesson.takeaway}</span></span><Check className="finished" size={20} aria-label="Пройден" /></li>
            )}</ul> : <p className="muted">Здесь появятся идеи из первого урока.</p>}
          </section>
          <details className="data-note">
            <summary>Как хранятся данные</summary>
            {progress.demo
              ? <p>В локальном демо вместо идентификатора Telegram используется случайный идентификатор браузера в cookie. Ответы и расписание повторений сохраняются в PostgreSQL отдельно от прогресса Telegram. Whisper на Cloudflare расшифровывает аудио, а DeepSeek через BazaarLink проверяет подтверждённый текст.</p>
              : <p>Кругозор использует ваш идентификатор Telegram, чтобы узнавать вас при новом открытии. Ответы, пройденные уроки и даты повторений сохраняются в базе Neon PostgreSQL. Приложение размещено на Vercel. Whisper на Cloudflare расшифровывает аудио, а DeepSeek через BazaarLink проверяет подтверждённый текст. Кругозор сохраняет текст проверенного ответа и результат. Аудио в базе не хранится.</p>}
          </details>
        </>}
      </>}
      {progress?.demo && !activity && <p className="demo-label">Локальное демо</p>}
    </div>
    </main>
    <footer className="dock">
      <nav className="frame dock-inner" aria-label="Основная навигация">{tabs.map(({ id, label, icon: Icon }) =>
        <button key={id} disabled={pending} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => navigate(id)}>
          <span className="nav-icon"><Icon size={20} strokeWidth={1.8} aria-hidden /></span>{label}
        </button>
      )}</nav>
    </footer>
  </>;
}

function ReviewList({ progress, onStart }: { progress: Progress; onStart: (item: Progress['reviews'][number]) => void }) {
  if (!progress.reviews.length) return <p className="muted">Пока нет вопросов на повторение.</p>;
  return <ul className="lesson-list">{progress.reviews.map(item => {
    const lesson = lessons.find(lesson => lesson.id === item.lessonId)!;
    return <li key={item.lessonId}>
      <span className="tile-icon"><RotateCcw size={20} aria-hidden /></span>
      <span className="lesson-name"><strong>{lesson.title}</strong><span>{item.due <= progress.day ? 'Пора повторить' : formatDay(item.due)}</span></span>
      {item.due <= progress.day && <button className="button secondary" onClick={() => onStart(item)}>Повторить <ArrowRight size={16} aria-hidden /></button>}
    </li>;
  })}</ul>;
}
