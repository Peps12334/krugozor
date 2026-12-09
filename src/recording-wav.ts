import { maxRecordingSeconds, wavSampleRate } from './review-contract';

export async function encodeReviewWav(recording: Blob) {
  const decoder = new OfflineAudioContext(1, 1, wavSampleRate);
  const buffer = await decoder.decodeAudioData(await recording.arrayBuffer());
  const samples = Math.min(buffer.length, wavSampleRate * maxRecordingSeconds);
  if (!samples) throw new Error('В записи не обнаружено звука.');
  const bytes = new ArrayBuffer(44 + samples * 2);
  const wav = new DataView(bytes);
  const label = (offset: number, tag: string) => {
    for (let i = 0; i < tag.length; i++) wav.setUint8(offset + i, tag.charCodeAt(i));
  };
  label(0, 'RIFF');
  wav.setUint32(4, bytes.byteLength - 8, true);
  label(8, 'WAVE');
  label(12, 'fmt ');
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, wavSampleRate, true);
  wav.setUint32(28, wavSampleRate * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  label(36, 'data');
  wav.setUint32(40, samples * 2, true);

  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  for (let i = 0; i < samples; i++) {
    let value = 0;
    for (const channel of channels) value += channel[i];
    value = Math.max(-1, Math.min(1, value / channels.length));
    wav.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return new Blob([bytes], { type: 'audio/wav' });
}
