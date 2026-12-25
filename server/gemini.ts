import fs from 'node:fs';
import { GoogleGenAI } from '@google/genai';
import type { ScoreBreakdown, TranscriptSegment, WordTiming } from '../src/types/index.ts';

function getApiKey(): string {
  const key = process.env['GEMINI_API_KEY']?.trim();
  if (!key || key === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add it in Settings > Secrets to run AI transcription and highlight detection.',
    );
  }
  return key;
}

export function isGeminiConfigured(): boolean {
  const key = process.env['GEMINI_API_KEY']?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

// Shared module-scope Gemini clients (per @google/genai SDK guidelines)
const ai = new GoogleGenAI({
  apiKey: process.env['GEMINI_API_KEY'],
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const audioAi = new GoogleGenAI({
  apiKey: process.env['GEMINI_API_KEY'],
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

function buildEstimatedWords(text: string, start: number, end: number): WordTiming[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const dur = Math.max(0.2, end - start);
  const step = dur / words.length;
  return words.map((word, idx) => ({
    word,
    start: Math.round((start + idx * step) * 100) / 100,
    end: Math.round((start + (idx + 1) * step) * 100) / 100,
  }));
}

function buildFallbackSegmentsFromText(fullText: string, durationSec: number): TranscriptSegment[] {
  const sentences = fullText
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter(Boolean);
  if (sentences.length === 0) return [];

  const totalChars = sentences.reduce((acc, s) => acc + s.length, 0) || 1;
  let cursor = 0;
  return sentences.map((text, idx) => {
    const share = (text.length / totalChars) * durationSec;
    const start = Math.round(cursor * 100) / 100;
    cursor += Math.max(1.2, share);
    const end = Math.min(durationSec, Math.round(cursor * 100) / 100);
    return {
      id: `seg-${idx + 1}`,
      start,
      end: Math.max(start + 0.5, end),
      text,
      words: buildEstimatedWords(text, start, Math.max(start + 0.5, end)),
    };
  });
}

export async function transcribeAudioFile(
  audioPath: string,
  durationSec: number,
): Promise<{
  language: string;
  fullText: string;
  segments: TranscriptSegment[];
  modelUsed: string;
}> {
  getApiKey();

  const stats = fs.statSync(audioPath);
  if (stats.size > 18 * 1024 * 1024) {
    throw new Error(
      'Extracted audio exceeds the inline transcription size limit (18 MB). Try a shorter video segment.',
    );
  }

  const base64Audio = fs.readFileSync(audioPath).toString('base64');

  const interaction = await audioAi.interactions.create({
    model: 'gemini-3.5-transcribe',
    input: [
      {
        type: 'audio',
        data: base64Audio,
        mime_type: 'audio/mp3',
      },
      {
        type: 'text',
        text: 'Transcribe all spoken words accurately with punctuation. Output only the clean transcript text.',
      },
    ],
    store: false,
  });

  const fullText = (interaction.output_text ?? '').trim();
  if (!fullText) {
    throw new Error(
      'No clear speech was detected in the video audio track. Please upload a video with audible narration or dialogue.',
    );
  }

  // Ask gemini-helium to align transcript text into natural timed segments matching durationSec
  let segments: TranscriptSegment[] = [];
  try {
    const alignInteraction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction:
        'You segment spoken transcripts into subtitle cues with realistic start and end timestamps in seconds spanning 0 to the provided duration. Keep every spoken word verbatim.',
      input: `Video duration: ${durationSec.toFixed(1)} seconds.\n\nTranscript:\n${fullText}`,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            language: { type: 'string' },
            segments: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  start: { type: 'number' },
                  end: { type: 'number' },
                  text: { type: 'string' },
                },
                required: ['start', 'end', 'text'],
              },
            },
          },
          required: ['language', 'segments'],
        },
      },
    });

    const parsed = JSON.parse((alignInteraction.output_text ?? '{}').trim()) as {
      language?: string;
      segments?: Array<{ start: number; end: number; text: string }>;
    };

    if (Array.isArray(parsed.segments) && parsed.segments.length > 0) {
      segments = parsed.segments
        .map((s, idx) => {
          const start = Math.max(0, Math.min(durationSec - 0.3, Number(s.start) || 0));
          const end = Math.max(start + 0.5, Math.min(durationSec, Number(s.end) || start + 2));
          const text = String(s.text || '').trim();
          return {
            id: `seg-${idx + 1}`,
            start: Math.round(start * 100) / 100,
            end: Math.round(end * 100) / 100,
            text,
            words: buildEstimatedWords(text, start, end),
          };
        })
        .filter((s) => s.text.length > 0);
    }

    if (segments.length > 0) {
      return {
        language: parsed.language || 'en',
        fullText,
        segments,
        modelUsed: 'gemini-3.5-transcribe + gemini-helium',
      };
    }
  } catch (err) {
    console.warn('Segment alignment fallback triggered:', err);
  }

  return {
    language: 'en',
    fullText,
    segments: buildFallbackSegmentsFromText(fullText, durationSec),
    modelUsed: 'gemini-3.5-transcribe',
  };
}

export interface DetectedClipCandidate {
  title: string;
  hookText: string;
  reasoning: string;
  startTime: number;
  endTime: number;
  viralScore: number;
  scoreBreakdown: ScoreBreakdown;
}

export async function detectHighlightsFromTranscript(params: {
  segments: TranscriptSegment[];
  durationSec: number;
  maxClips: number;
  videoTitle: string;
}): Promise<DetectedClipCandidate[]> {
  getApiKey();

  const formattedTranscript = params.segments
    .map((s) => `[${s.start.toFixed(1)}s - ${s.end.toFixed(1)}s] ${s.text}`)
    .join('\n');

  const targetCount = Math.max(
    1,
    Math.min(params.maxClips, params.durationSec < 45 ? 2 : params.durationSec < 120 ? 3 : 5),
  );
  const minLen = params.durationSec < 30 ? Math.max(4, Math.floor(params.durationSec * 0.4)) : 12;
  const maxLen = params.durationSec < 60 ? Math.max(minLen + 2, Math.floor(params.durationSec)) : 60;

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction:
      'You are an editorial short-form video producer. Select the most engaging standalone moments for TikTok, YouTube Shorts, Instagram Reels, and Facebook Reels. Prioritize strong opening hooks, clear takeaways, emotional moments, storytelling, and crisp Q&A. Score each clip from 0 to 100 based strictly on editorial craft (hookStrength, contentClarity, emotionalEngagement, standaloneContext, pacingInterest, durationFit). Never claim virality is guaranteed. Keep timestamps strictly within [0, duration].',
    input: `Project Title: ${params.videoTitle}
Total Video Duration: ${params.durationSec.toFixed(1)} seconds.
Please select up to ${targetCount} distinct clips. Ideal clip duration is ${minLen}s to ${maxLen}s.

Timestamped Transcript:
${formattedTranscript}`,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          clips: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                hookText: { type: 'string' },
                reasoning: { type: 'string' },
                startTime: { type: 'number' },
                endTime: { type: 'number' },
                viralScore: { type: 'integer' },
                scoreBreakdown: {
                  type: 'object',
                  properties: {
                    hookStrength: { type: 'integer' },
                    contentClarity: { type: 'integer' },
                    emotionalEngagement: { type: 'integer' },
                    standaloneContext: { type: 'integer' },
                    pacingInterest: { type: 'integer' },
                    durationFit: { type: 'integer' },
                  },
                  required: [
                    'hookStrength',
                    'contentClarity',
                    'emotionalEngagement',
                    'standaloneContext',
                    'pacingInterest',
                    'durationFit',
                  ],
                },
              },
              required: [
                'title',
                'hookText',
                'reasoning',
                'startTime',
                'endTime',
                'viralScore',
                'scoreBreakdown',
              ],
            },
          },
        },
        required: ['clips'],
      },
    },
  });

  const rawText = (interaction.output_text ?? '').trim();
  const parsed = JSON.parse(rawText) as { clips?: DetectedClipCandidate[] };
  const list = Array.isArray(parsed.clips) ? parsed.clips : [];

  if (list.length === 0) {
    throw new Error('AI analysis did not return any clip segments for this transcript.');
  }

  const clamp100 = (n: number) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));

  return list.slice(0, params.maxClips).map((c, idx) => {
    const start = Math.max(0, Math.min(params.durationSec - 2, Number(c.startTime) || 0));
    const end = Math.max(start + 2, Math.min(params.durationSec, Number(c.endTime) || params.durationSec));
    const b = c.scoreBreakdown ?? ({} as ScoreBreakdown);
    const breakdown: ScoreBreakdown = {
      hookStrength: clamp100(b.hookStrength),
      contentClarity: clamp100(b.contentClarity),
      emotionalEngagement: clamp100(b.emotionalEngagement),
      standaloneContext: clamp100(b.standaloneContext),
      pacingInterest: clamp100(b.pacingInterest),
      durationFit: clamp100(b.durationFit),
    };
    const avgScore = Math.round(
      (breakdown.hookStrength +
        breakdown.contentClarity +
        breakdown.emotionalEngagement +
        breakdown.standaloneContext +
        breakdown.pacingInterest +
        breakdown.durationFit) /
        6,
    );

    return {
      title: String(c.title || `Highlight Clip ${idx + 1}`).slice(0, 90),
      hookText: String(c.hookText || '').slice(0, 180),
      reasoning: String(c.reasoning || '').slice(0, 400),
      startTime: Math.round(start * 100) / 100,
      endTime: Math.round(end * 100) / 100,
      viralScore: clamp100(c.viralScore || avgScore),
      scoreBreakdown: breakdown,
    };
  });
}
