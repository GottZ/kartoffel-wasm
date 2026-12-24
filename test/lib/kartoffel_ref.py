"""Shared Python helpers for the parity tests: the original model, the exported ONNX graphs run
with onnxruntime, and signal measures (log-mel distance, SNR)."""

import sys
from pathlib import Path

import numpy as np


def load_upstream(upstream):
    upstream = Path(upstream)
    for p in (upstream, upstream / "src"):
        if str(p) not in sys.path:
            sys.path.insert(0, str(p))
    from kartoffel_tinyvoca_v6 import KartoffelTinyVocaV6

    return KartoffelTinyVocaV6.from_pretrained(str(upstream), device="cpu", frontend="own").eval()


def session(path, threads=1):
    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = threads
    opts.inter_op_num_threads = 1
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])


class OnnxPipeline:
    """The page's pipeline with onnxruntime for Python: encoder, decoder, flow steps, upstream vocoder."""

    def __init__(self, onnx_dir, upstream, threads=1):
        onnx_dir, upstream = Path(onnx_dir), Path(upstream)
        self.enc = session(onnx_dir / "encoder.onnx", threads)
        self.dec = session(onnx_dir / "decoder.onnx", threads)
        self.flow = session(onnx_dir / "flow.onnx", threads)
        self.voc = session(upstream / "onnx" / "vocoder.onnx", threads)

    def durations(self, ids, stress, sp, emo, scale):
        return self.enc.run(None, {
            "tokens": np.array([ids], np.int64), "stress": np.array([stress], np.int64),
            "voice": np.array([sp], np.int64), "emotion": np.array([emo], np.int64),
            "emotion_scale": np.array([scale], np.float32)})

    def acoustic(self, ids, stress, sp, emo, scale, seed, steps, noise_scale):
        import torch

        h, style, dur = self.durations(ids, stress, sp, emo, scale)
        n = max(int(dur.sum()), 1)
        g = torch.Generator().manual_seed(seed)
        noise = torch.randn((1, n, 80), generator=g, dtype=torch.float32).numpy()
        x, ac, f0, uv = self.dec.run(None, {"h": h, "style": style, "durations": dur, "noise": noise,
                                            "noise_scale": np.array([noise_scale], np.float32)})
        dt = np.array([1.0 / steps], np.float32)
        for s in range(steps):
            t = np.array([s * (1.0 / steps)], np.float32)
            (x,) = self.flow.run(None, {"x": x, "t": t, "dt": dt, "ac": ac, "style": style})
        mel = (x * np.float32(5.0) - np.float32(5.0)).astype(np.float32)
        return dur, mel, f0, uv

    def vocode(self, mel, f0, uv):
        (wave,) = self.voc.run(None, {"mel": mel, "f0": f0, "uv": uv})
        return normalize(wave[0])


def normalize(wav):
    """synthesize(normalize=True): peak at 0.92."""
    wav = np.asarray(wav, dtype=np.float32)
    peak = float(np.max(np.abs(wav)))
    return wav * np.float32(0.92 / peak) if peak > 1e-6 else wav


def log_mel(wav, sr=24000, n_fft=1024, hop=256, n_mels=80):
    import scipy.signal as ss

    _, _, z = ss.stft(np.asarray(wav, np.float64), fs=sr, window="hann", nperseg=n_fft, noverlap=n_fft - hop,
                      boundary=None, padded=False)
    power = np.abs(z) ** 2
    mels = np.linspace(0.0, 2595.0 * np.log10(1.0 + (sr / 2) / 700.0), n_mels + 2)
    hz = 700.0 * (10 ** (mels / 2595.0) - 1.0)
    bins = np.fft.rfftfreq(n_fft, 1.0 / sr)
    fb = np.zeros((n_mels, len(bins)))
    for i in range(n_mels):
        lo, ce, hi = hz[i], hz[i + 1], hz[i + 2]
        fb[i] = np.clip(np.minimum((bins - lo) / (ce - lo), (hi - bins) / (hi - ce)), 0, None)
    return 10.0 * np.log10(fb @ power + 1e-10)


def mel_distance(a, b):
    """Mean absolute log-mel difference in dB, over the time-frequency cells within 60 dB of the
    loudest cell of either signal (silence and the noise floor do not count)."""
    n = min(len(a), len(b))
    ma, mb = log_mel(a[:n]), log_mel(b[:n])
    loud = np.maximum(ma, mb) > (max(ma.max(), mb.max()) - 60.0)
    return float(np.abs(ma - mb)[loud].mean())


def for_whisper(wav):
    """24 kHz to the 16 kHz faster-whisper takes a bare array to be."""
    from scipy.signal import resample_poly

    return resample_poly(np.asarray(wav, np.float32), 2, 3).astype(np.float32)


def snr(ref, test):
    n = min(len(ref), len(test))
    err = np.asarray(ref[:n], np.float64) - np.asarray(test[:n], np.float64)
    return float(10 * np.log10(np.sum(np.asarray(ref[:n], np.float64) ** 2) / max(np.sum(err ** 2), 1e-30)))
