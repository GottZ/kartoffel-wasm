// Messages between the page and the synthesis worker.

export interface Asset {
  /** file name in dist/; worker assets end in .gz and are inflated in the worker */
  file: string;
  /** bytes of the file as served */
  size: number;
  /** bytes after inflating */
  rawSize: number;
}

/** The models the page offers; the first one is the default. */
export const MODEL_IDS = ['nano', 'v0.6'] as const;
export type ModelId = (typeof MODEL_IDS)[number];

export type SharedAsset = 'ortWasm' | 'ortMjs' | 'lexicon' | 'g2p' | 'tables';

export interface Assets {
  /** runtime and German front end: the same for every model */
  shared: Record<SharedAsset, Asset>;
  /** the graphs of each model, downloaded when it is chosen */
  models: { nano: Record<'acoustic' | 'vocoder', Asset>; 'v0.6': Record<'encoder' | 'decoder' | 'flow' | 'vocoder', Asset> };
}

export interface ModelInfo {
  voices: string[];
  usableVoices: string[];
  emotions: string[];
  sampleRate: number;
}

export interface Voice {
  voice: string;
  emotion: string;
  scale: number;
  /** v0.6 only: Nano's graphs draw their random numbers themselves */
  seed: number;
  /** v0.6 only */
  steps: number;
  /** Nano only, for tests: 0 makes the acoustic model's output repeatable */
  noise?: number;
}

export type ToWorker =
  /** `request` counts up; only the newest request is answered */
  | { type: 'load'; request: number; model: ModelId; threads?: number }
  | ({ type: 'speak'; id: number; text: string } & Voice)
  | { type: 'stop'; id: number }
  | { type: 'phonemize'; id: number; text: string }
  | ({ type: 'acoustic'; id: number; ids: number[]; stress: number[] } & Voice);

export interface FileProgress {
  name: string;
  loaded: number;
  total: number;
  cached: boolean;
}

export type FromWorker =
  | { type: 'progress'; files: FileProgress[] }
  | {
      type: 'ready';
      request: number;
      model: ModelId;
      threads: number;
      crossOriginIsolated: boolean;
      timings: { download: number; sessions: number; frontend: number; total: number };
      fromCache: string[];
    }
  /** loading a model failed; `current` is the model that still speaks, if any */
  | { type: 'load-error'; request: number; current: ModelId | null; message: string }
  | { type: 'start'; id: number; pieces: number; tokens: number; frontendMs: number; unknown: string[] }
  | { type: 'audio'; id: number; index: number; samples: Float32Array; seconds: number; computeMs: number; frames: number }
  | {
      type: 'done';
      id: number;
      audioSeconds: number;
      computeMs: number;
      stopped: boolean;
      /** milliseconds spent in each graph since the model was loaded, summed over all calls */
      stages: Record<string, number>;
    }
  | { type: 'error'; id: number; kind: string; message: string }
  | { type: 'phonemized'; id: number; ids?: number[]; stress?: number[]; error?: string }
  | {
      type: 'acoustic';
      id: number;
      mel: Float32Array;
      f0: Float32Array;
      uv: Float32Array;
      durations: number[];
      wave: Float32Array;
      ms: number;
    };
