import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, BarChart3, BookOpen, Check, Clock3, Compass, RotateCcw, X } from 'lucide-react';
import type { Answer, Progress } from '../server/db';
import { QuestionReply } from './QuestionReply';
import { isAcceptedVerdict } from './review-contract';
import type { ReviewAssessment } from './review-contract';
import { checkAnswer, getProgress, saveAnswer, telegram } from './service';
import type { Snapshot } from './service';
import { stories } from './stories';
import type { Story } from './stories';

const tabs = [
  { id: 'today', label: 'Сегодня', icon: Compass },
  { id: 'topics', label: 'Темы', icon: BookOpen },
  { id: 'progress', label: 'Прогресс', icon: BarChart3 },
] as const;
type Tab = typeof tabs[number]['id'];
type Activity = { story: Story; phase: 'scene' | 'review'; round: number; answer?: Answer; assessment?: ReviewAssessment; result?: boolean };

const formatDay = (day: string) => new Intl.DateTimeFormat('ru', {
  day: 'numeric', month: 'long', timeZone: 'UTC',
}).format(new Date(day));
const questionCount = (count: number) => `${count} ${count === 1 ? 'вопрос' : count < 5 ? 'вопроса' : 'вопросов'}`;
const errorMessage = (error: unknown) =>
  error instanceof Error && error.name !== 'TypeError' ? error.message : 'Связь прервалась. Попробуйте ещё раз.';

function Meter({ count, total }: { count: number; total: number }) {
  return <div className="meter" role="progressbar" aria-label="Пройдено сцен" aria-valuemin={0} aria-valuemax={total} aria-valuenow={count}>
    {Array.from({ length: total }, (_, index) => <span key={index} className={index < count ? 'filled' : ''} />)}
  </div>;
}

function StoryList({ progress, onStart }: { progress: Progress; onStart: (story: Story) => void }) {
  return <ul className="story-list">{stories.map(story => {
    const status = progress.stories[story.id];
    const answered = status?.answered ?? 0;
    return <li key={story.id}>
      <img className="story-thumbnail" src={`/${story.illustration.file}.webp`} alt="" />
      <div className="story-summary">
        <p className="story-era">{story.era}</p>
        <h2 id={`story-title-${story.id}`}>{story.title}</h2>
        <p>{story.introduction}</p>
        {answered > 0 && <Meter count={answered} total={story.scenes.length} />}
        <div className="story-list-action">
          <span>{answered ? `${answered} из ${story.scenes.length} сцен` : `${story.scenes.length} сцен`}</span>
          {status?.completed ? <span className="finished"><Check size={17} aria-hidden /> Пройдена</span> :
            <button className="button secondary" aria-describedby={`story-title-${story.id}`} onClick={() => onStart(story)}>{answered ? 'Продолжить' : 'Начать'} <ArrowRight size={17} aria-hidden /></button>}
        </div>
      </div>
    </li>;
  })}</ul>;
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
  }, [tab, activity?.story.id, activity?.phase, activity?.round, activity?.result]);

  const savedAnswer = activity?.answer;
  const choiceAnswer = savedAnswer && 'choice' in savedAnswer ? savedAnswer : undefined;
  const assessment = activity?.assessment;
  const finalAssessment = assessment?.verdict === 'clarify' ? undefined : assessment;
  const answered = !!(savedAnswer || finalAssessment);
  const verdict = savedAnswer && 'verdict' in savedAnswer ? savedAnswer.verdict : finalAssessment?.verdict;
  const correct = savedAnswer?.correct ?? isAcceptedVerdict(verdict);
  const feedback = savedAnswer && 'feedback' in savedAnswer ? savedAnswer.feedback : finalAssessment?.feedback;

  useEffect(() => {
    if (answered && !activity?.result) feedbackRef.current?.focus();
  }, [answered, activity?.result]);

  const completed = stories.filter(story => progress?.stories?.[story.id]?.completed);
  const unfinished = stories.filter(story => !progress?.stories?.[story.id]?.completed);
  const next = unfinished.find(story => progress?.stories?.[story.id]?.answered) ?? unfinished[0];
  const reviews = progress?.activeStoryReviews ?? [];
  const due = reviews.filter(item => progress && item.due <= progress.day);

  function navigate(destination: Tab) {
    if (pending) return;
    setError('');
    setActivity(undefined);
    setTab(destination);
    pageRef.current?.scrollTo(0, 0);
    void refresh();
  }

  function start(story: Story) {
    const round = (progress?.stories?.[story.id]?.answered ?? 0) + 1;
    if (round > story.scenes.length) return;
    setError('');
    setActivity({ story, phase: 'scene', round });
  }

  function startReview(item = due[0]) {
    const story = stories.find(candidate => candidate.id === item?.lessonId);
    if (!story) return;
    setError('');
    setActivity({ story, phase: 'review', round: item.round });
  }

  async function submitAnswer(value: number | string) {
    if (!activity || answered || pending) return;
    revision.current++;
    setPending(true);
    setError('');
    const { story, phase, round } = activity;
    try {
      if (typeof value === 'number') {
        const response = await saveAnswer({ lessonId: story.id, phase, round, choice: value });
        setActivity({ ...activity, answer: response.answer, assessment: undefined });
        setProgress(response.progress);
      } else {
        const { progress: updated, ...result } = await checkAnswer(story.id, phase, round, value);
        setActivity({ ...activity, assessment: result });
        if (updated) setProgress(updated);
      }
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      revision.current++;
      setPending(false);
    }
  }

  const isReview = activity?.phase === 'review';
  const scene = activity?.phase === 'scene' ? activity.story.scenes[activity.round - 1] : undefined;
  const question = isReview ? activity?.story.review : scene;
  const savedReview = reviews.find(review => review.lessonId === activity?.story.id);
  const nextScene = activity?.phase === 'scene' && activity.round < activity.story.scenes.length;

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
            <h1 ref={titleRef} tabIndex={-1}>{isReview ? correct ? 'Идею освежили' : 'Эту идею ещё повторим' : 'История пройдена'}</h1>
            <p className="takeaway">{activity.story.takeaway}</p>
            {!isReview && <div className="result-progress"><p>Пройдено <strong>{activity.story.scenes.length} из {activity.story.scenes.length} сцен</strong></p><Meter count={activity.story.scenes.length} total={activity.story.scenes.length} /></div>}
            <p className="schedule"><Clock3 size={18} aria-hidden /> {savedReview ? `Вернёмся к этой идее ${formatDay(savedReview.due)}.` : 'Все повторения этой идеи пройдены.'}</p>
            <div className="actions">
              {isReview && due.length > 0 && <button className="button primary" onClick={() => startReview()}>Следующее повторение <ArrowRight size={18} aria-hidden /></button>}
              <button className={`button ${isReview && due.length ? 'secondary' : 'primary'}`} onClick={() => navigate('topics')}>К историям <ArrowRight size={18} aria-hidden /></button>
            </div>
          </section> : <section className="question-panel">
            <div className="question-meta">
              <span className="eyebrow">{activity.story.title}</span>
              <span className="nowrap">{isReview ? 'Повторение' : `Сцена ${activity.round} из ${activity.story.scenes.length}`}</span>
            </div>
            {scene && <>
              <div className="scene-meter"><Meter count={answered ? activity.round : activity.round - 1} total={activity.story.scenes.length} /></div>
              <div className="scene-opening">
                <p id="scene-setting" className="scene-setting">{scene.setting}</p>
                <p className="scene-title">{scene.title}</p>
                <p id="scene-lead" className="scene-lead">{scene.lead}</p>
              </div>
            </>}
            <h1 ref={titleRef} tabIndex={-1} aria-describedby={scene ? 'scene-setting scene-lead' : undefined}>{question.prompt}</h1>
            {!answered && <QuestionReply key={`${activity.story.id}:${activity.phase}:${activity.round}`}
              lessonId={activity.story.id} phase={activity.phase} round={activity.round}
              pending={pending} clarification={activity.assessment} onCheck={submitAnswer} />}
            {scene && (!answered || choiceAnswer) && <details key={activity.round} className="choice-fallback" open={choiceAnswer ? true : undefined}>
              <summary>Выбрать вариант ответа</summary>
              <div className="answers" aria-label="Варианты ответа">
                {scene.options.map((option, index) => {
                  const right = !!choiceAnswer && scene.correct === index;
                  const wrong = choiceAnswer?.choice === index && !right;
                  return <button key={option} disabled={pending || answered} className={`answer ${right ? 'right' : wrong ? 'wrong' : ''}`} onClick={() => submitAnswer(index)}>
                    <span className="option-letter" aria-hidden>{['А', 'Б', 'В', 'Г'][index]}</span>
                    {option}
                    {right && <Check size={20} aria-label="Правильный вариант" />}
                    {wrong && <X size={20} aria-label="Вы выбрали этот вариант" />}
                  </button>;
                })}
              </div>
            </details>}
            {error && <p className="error" role="alert">{error}</p>}
            {answered && <section className="feedback" aria-label="Что произошло">
              <h2 tabIndex={-1} ref={feedbackRef}>{verdict === 'alternative' ? 'Разумное альтернативное решение' : correct ? 'Верно!' : 'Решение не подходит'}</h2>
              {feedback && feedback !== question.explanation && <p>{feedback}</p>}
              {scene && <h3 className="historical-heading">Как это было</h3>}
              <p>{question.explanation}</p>
              <QuestionSource url={question.source ?? activity.story.source} />
              <button className="button primary" onClick={() => setActivity(nextScene
                ? { story: activity.story, phase: 'scene', round: activity.round + 1 }
                : { ...activity, result: true })}>
                {isReview ? 'Готово' : nextScene ? 'Следующая сцена' : 'К итогам'} <ArrowRight size={18} aria-hidden />
              </button>
            </section>}
          </section>}
        </> : <>
          {error && <p className="error" role="alert">{error} <button className="text-button" onClick={refresh}>Обновить</button></p>}
          {tab === 'today' && <>
            <div className="page-intro today-intro"><h1>Сегодня<span>.</span></h1></div>
            {next ? <article className="hero">
              <div className="hero-content">
                <div className="hero-meta"><span className="eyebrow">Интерактивная история</span><span className="duration">{next.scenes.length} сцен</span></div>
                <h2>{next.title}</h2>
                <p className="hero-intro">{next.introduction}</p>
                <button className="button primary" onClick={() => start(next)}>{progress.stories?.[next.id]?.answered ? 'Продолжить' : 'Начать'} <ArrowRight size={20} aria-hidden /></button>
              </div>
              <figure className={`hero-art ${next.id === 'photography' ? 'hero-art-engraving' : ''}`}>
                <img src={`/${next.illustration.file}.webp`} alt="" />
                <figcaption className="image-caption"><strong>{next.illustration.caption}</strong><span>{next.era}</span></figcaption>
              </figure>
            </article> : <section className="state-box panel"><h2>Все истории пройдены</h2><p>Когда подойдёт срок, можно будет вернуться к главным идеям.</p><button className="button secondary" onClick={() => navigate('progress')}>Посмотреть прогресс <ArrowRight size={18} aria-hidden /></button></section>}
            {due.length > 0 && <section className="review-strip">
              <span className="tile-icon"><RotateCcw size={22} aria-hidden /></span>
              <div><h2>Пора повторить</h2><p>{questionCount(due.length)} на сегодня</p></div>
              <button className="button secondary" onClick={() => startReview()}>Повторить <ArrowRight size={17} aria-hidden /></button>
            </section>}
            <div className="story-index-link"><button className="text-button" onClick={() => navigate('topics')}>Все истории <ArrowUpRight size={17} aria-hidden /></button></div>
          </>}
          {tab === 'topics' && <>
            <div className="page-intro"><h1>Темы<span>.</span></h1></div>
            <StoryList progress={progress} onStart={start} />
          </>}
          {tab === 'progress' && <>
            <div className="page-intro"><h1>Прогресс<span>.</span></h1><p>Пройдено историй: {completed.length} из {stories.length}</p></div>
            <section className="panel content-panel">
              <h2>Повторения</h2>
              {!reviews.length ? <p className="muted">Первое повторение появится после прохождения истории.</p> :
                <ul className="lesson-list">{reviews.map(item => {
                  const story = stories.find(story => story.id === item.lessonId)!;
                  return <li key={item.lessonId}>
                    <span className="tile-icon"><RotateCcw size={20} aria-hidden /></span>
                    <span className="lesson-name"><strong>{story.title}</strong><span>{item.due <= progress.day ? 'Пора повторить' : formatDay(item.due)}</span></span>
                    {item.due <= progress.day && <button className="button secondary" onClick={() => startReview(item)}>Повторить <ArrowRight size={16} aria-hidden /></button>}
                  </li>;
                })}</ul>}
            </section>
            <div className="spaced"><StoryList progress={progress} onStart={start} /></div>
            <details className="data-note">
              <summary>Как хранятся данные</summary>
              {progress.demo
                ? <p>Локальное демо узнаёт этот браузер по случайному идентификатору в cookie. Прогресс хранится отдельно от Telegram.</p>
                : <p>Кругозор использует ваш идентификатор Telegram, чтобы восстановить прогресс при открытии. Подтверждённый текст и результат сохраняются в базе Neon PostgreSQL. Приложение размещено на Vercel.</p>}
              <p>Whisper на Cloudflare расшифровывает аудио. Подтверждённый текст проверяет DeepSeek через BazaarLink, а при сбое его может проверить Llama на Cloudflare. Аудио в базе не хранится.</p>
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
