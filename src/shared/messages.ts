// Messages between the page and the synthesis worker.

export interface Asset {
  /** file name in dist/; worker assets end in .gz and are inflated in the worker */
  file: string;
  /** bytes of the file as served */
  size: number;
  /** bytes after inflating */
  rawSize: number;
}

export interface Assets {
  ortWasm: Asset;
  ortMjs: Asset;
  encoder: Asset;
  decoder: Asset;
  flow: Asset;
  vocoder: Asset;
  lexicon: Asset;
  g2p: Asset;
  tables: Asset;
}

export interface Voice {
  voice: string;
  emotion: string;
  scale: number;
  seed: number;
  steps: number;
}

export type ToWorker =
  | { type: 'load'; threads?: number }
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
      threads: number;
      crossOriginIsolated: boolean;
      timings: { download: number; sessions: number; frontend: number; total: number };
      fromCache: string[];
    }
  | { type: 'start'; id: number; pieces: number; tokens: number; frontendMs: number; unknown: string[] }
  | { type: 'audio'; id: number; index: number; samples: Float32Array; seconds: number; computeMs: number; frames: number }
  | {
      type: 'done';
      id: number;
      audioSeconds: number;
      computeMs: number;
      stopped: boolean;
      /** milliseconds spent in each graph since the worker started, summed over all calls */
      stages: { encoder: number; decoder: number; flow: number; vocoder: number };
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
