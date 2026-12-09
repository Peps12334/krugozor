import { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import type { Phase } from '../server/db';
import { audioType, maxAudioBytes, maxRecordingSeconds, maxReviewText, reviewAudioFormats } from './review-contract';
import type { ReviewAssessment } from './review-contract';
import { transcribeAnswer } from './service';
import { encodeReviewWav } from './recording-wav';

type Stage = 'idle' | 'requesting' | 'recording' | 'transcribing';
type Capture = {
  controller: AbortController;
  recorder?: MediaRecorder;
  stream?: MediaStream;
  timer?: number;
};

function release(capture: Capture) {
  window.clearTimeout(capture.timer);
  const recorder = capture.recorder;
  if (recorder) {
    recorder.ondataavailable = null;
    recorder.onstop = null;
    recorder.onerror = null;
    if (recorder.state !== 'inactive') {
      try { recorder.stop(); } catch { /* The tracks below are still released. */ }
    }
  }
  capture.stream?.getTracks().forEach(track => track.stop());
}

export function QuestionReply({ lessonId, phase, round, pending, clarification, onCheck }: {
  lessonId: string;
  phase: Phase;
  round: number;
  pending: boolean;
  clarification?: ReviewAssessment;
  onCheck: (text: string) => void;
}) {
  const [stage, setStage] = useState<Stage>('idle');
  const [editorOpen, setEditorOpen] = useState(false);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const active = useRef<Capture | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);

  useEffect(() => () => {
    const capture = active.current;
    active.current = null;
    if (capture) {
      capture.controller.abort();
      release(capture);
    }
  }, []);

  useEffect(() => {
    if (editorOpen && stage === 'idle' && !pending) editor.current?.focus();
  }, [editorOpen, stage, pending]);

  function openEditor() {
    setEditorOpen(true);
    editor.current?.focus();
  }

  function fail(capture: Capture, message: string) {
    if (active.current !== capture) return;
    active.current = null;
    release(capture);
    setProblem(message);
    setStage('idle');
    setEditorOpen(true);
  }

  async function start() {
    if (active.current || pending) return;
    const capture: Capture = { controller: new AbortController() };
    active.current = capture;
    setProblem('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      fail(capture, 'В этом окне микрофон недоступен. Напишите ответ.');
      return;
    }

    setStage('requesting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      capture.stream = stream;
      if (active.current !== capture) {
        release(capture);
        return;
      }

      const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', ...Object.keys(reviewAudioFormats)]
        .find(mime => MediaRecorder.isTypeSupported?.(mime));
      const recorder = new MediaRecorder(stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 64_000 });
      capture.recorder = recorder;
      const chunks: Blob[] = [];
      let size = 0;
      recorder.ondataavailable = ({ data }) => {
        if (data.size === 0) return;
        size += data.size;
        if (size > maxAudioBytes) {
          fail(capture, 'Запись слишком большая. Попробуйте ответить короче или напишите ответ.');
          return;
        }
        chunks.push(data);
      };
      recorder.onerror = () => fail(capture, 'Запись прервалась. Попробуйте снова или напишите ответ.');
      recorder.onstop = async () => {
        if (active.current !== capture) return;
        release(capture);
        const mime = audioType(recorder.mimeType || chunks[0]?.type || '');
        if (!mime || !size) {
          fail(capture, 'Не удалось прочитать запись. Попробуйте снова или напишите ответ.');
          return;
        }
        setStage('transcribing');
        try {
          const wave = await encodeReviewWav(new Blob(chunks, { type: mime }));
          if (active.current !== capture) return;
          const result = await transcribeAnswer(lessonId, phase, round, wave, capture.controller.signal);
          if (active.current !== capture) return;
          active.current = null;
          setText(result.text);
          setEditorOpen(true);
          setStage('idle');
        } catch (error) {
          const message = error instanceof Error && error.name !== 'TypeError' ? error.message : 'Не удалось расшифровать запись.';
          fail(capture, `${message} Можно написать ответ здесь.`);
        }
      };
      recorder.start(250);
      capture.timer = window.setTimeout(() => {
        if (active.current === capture) stop();
      }, maxRecordingSeconds * 1000);
      setStage('recording');
    } catch (error) {
      const denied = error instanceof DOMException && error.name === 'NotAllowedError';
      fail(capture, denied ? 'Доступ к микрофону не предоставлен. Напишите ответ.'
        : 'Не удалось запустить микрофон. Напишите ответ или попробуйте ещё раз.');
    }
  }

  function stop() {
    const capture = active.current;
    if (capture?.recorder?.state !== 'recording') return;
    try {
      capture.recorder.stop();
    } catch {
      fail(capture, 'Не удалось остановить запись. Напишите ответ или попробуйте ещё раз.');
    }
  }

  function cancelRecording() {
    const capture = active.current;
    active.current = null;
    if (capture) {
      capture.controller.abort();
      release(capture);
    }
    setStage('idle');
    openEditor();
  }

  const busy = stage !== 'idle' || pending;
  return <section className="review-reply" aria-label="Ваш ответ">
    <div className="actions">
      {stage === 'recording'
        ? <button className="button primary" type="button" onClick={stop}><Square size={16} aria-hidden /> Остановить</button>
        : <button className={`button ${editorOpen ? 'secondary' : 'primary'}`} type="button" onClick={start} disabled={busy}>
          <Mic size={17} aria-hidden /> {text ? 'Записать заново' : 'Ответить голосом'}
        </button>}
      {stage === 'idle'
        ? !editorOpen && <button className="button secondary" type="button" onClick={openEditor}>Написать ответ</button>
        : <button className="button secondary" type="button" onClick={cancelRecording}>Написать ответ</button>}
    </div>
    {stage === 'idle' && !editorOpen && <p className="review-hint">Запись до {maxRecordingSeconds} секунд. Запись отправляется в Cloudflare для расшифровки.</p>}
    {stage !== 'idle' && <p className="review-hint" role="status">
      {stage === 'requesting' ? 'Разрешите доступ к микрофону.' : stage === 'recording'
        ? `Идёт запись. До ${maxRecordingSeconds} секунд.` : 'Расшифровываем запись…'}
    </p>}
    {problem && <p className="error" role="alert">{problem}</p>}
    {editorOpen && <form className="review-editor" onSubmit={event => {
      event.preventDefault();
      if (!busy && text.trim()) onCheck(text.trim());
    }}>
      <label htmlFor="review-answer">Ваш ответ</label>
      <textarea id="review-answer" ref={editor} value={text} onChange={event => setText(event.target.value)}
        rows={4} maxLength={maxReviewText} disabled={busy} placeholder="Ответьте своими словами" />
      {clarification && <div className="review-clarification" role="status"><strong>Нужно уточнить</strong><p>{clarification.feedback}</p></div>}
      <button className="button primary" type="submit" disabled={busy || !text.trim()}>{pending ? 'Проверяем…' : 'Проверить'}</button>
    </form>}
  </section>;
}
