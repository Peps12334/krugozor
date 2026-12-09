export const maxReviewText = 600;
export const maxAudioBytes = 2 * 1024 * 1024;
export const maxRecordingSeconds = 30;
export const wavSampleRate = 16_000;

export const reviewAudioFormats = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
} as const;

export type ReviewAudioType = keyof typeof reviewAudioFormats;

export function audioType(mime: string): ReviewAudioType | undefined {
  const format = mime.split(';', 1)[0].trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(reviewAudioFormats, format) ? format as ReviewAudioType : undefined;
}

export type ReviewAssessment = {
  verdict: 'correct' | 'incorrect' | 'clarify';
  feedback: string;
};
