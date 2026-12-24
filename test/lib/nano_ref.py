"""Shared Python helpers for the Nano tests: the original model with and without its random
numbers, the published ONNX graphs, and what the page does to the signal after the vocoder."""

import contextlib
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from kartoffel_ref import normalize, session  # noqa: E402

SAMPLE_RATE = 24000
FADE_MS = 10.0
EMOTIONS = ["neutral", "angry", "happy", "sad"]


def load_nano(upstream):
    upstream = Path(upstream)
    for p in (upstream, upstream / "src"):
        if str(p) not in sys.path:
            sys.path.insert(0, str(p))
    import kartoffel_tinyvoca as kt

    assert list(kt.EMOTIONS) == EMOTIONS
    return kt.KartoffelTinyVoca.from_pretrained(str(upstream), device="cpu", frontend="own").eval()


@contextlib.contextmanager
def without_noise():
    """Run the unmodified synthesize with every random number set to zero."""
    import torch

    draw = torch.randn

    def zeros(*size, generator=None, **kw):
        return torch.zeros(*size, **kw)

    torch.randn = zeros
    try:
        yield
    finally:
        torch.randn = draw


class Recorder:
    """Keeps what synthesize hands to the vocoder and the durations it predicted."""

    def __init__(self, m):
        self.mel = self.f0 = self.uv = self.durations = None
        m.vocoder.register_forward_pre_hook(self._vocoder)
        predict = m.model.predict_durations

        def recorded(*args, **kw):
            dur = predict(*args, **kw)
            self.durations = dur[0].numpy().copy()
            return dur

        m.model.predict_durations = recorded

    def _vocoder(self, _module, inputs):
        self.mel, self.f0, self.uv = (t[0].detach().numpy().copy() for t in inputs)


def finish(wave):
    """The end of synthesize, which no graph contains: 10 ms fade-out, then peak at 0.92."""
    wave = np.asarray(wave, np.float32).copy()
    n = min(len(wave), int(round(SAMPLE_RATE * FADE_MS / 1000.0)))
    if n > 1:
        wave[-n:] *= 0.5 * (1.0 + np.cos(np.linspace(0.0, math.pi, n, dtype=np.float32)))
    return normalize(wave)


def silent_vocoder(path, out):
    """A copy of the page's vocoder whose RandomNormalLike gives zeros, for sample-by-sample comparisons."""
    import onnx
    from onnx import helper

    model = onnx.load(str(path))
    nodes = [helper.make_node("Sub", [n.input[0], n.input[0]], list(n.output), name=n.name) if n.op_type == "RandomNormalLike" else n
             for n in model.graph.node]
    assert sum(n.op_type == "RandomNormalLike" for n in model.graph.node) == 1
    del model.graph.node[:]
    model.graph.node.extend(nodes)
    onnx.save(model, str(out))
    return out


class NanoPipeline:
    """The page's pipeline for Nano with onnxruntime for Python; vocoder is build/onnx/nano-vocoder.onnx."""

    def __init__(self, upstream, vocoder, threads=1):
        self.ac = session(Path(upstream) / "onnx" / "acoustic.onnx", threads)
        self.voc = session(vocoder, threads)

    def acoustic(self, ids, stress, sp, emo, strength, noise_scale=1.0):
        mel, f0, uv, dur = self.ac.run(["mel", "f0", "uv", "durations"], {
            "tokens": np.array([ids], np.int64), "stress": np.array([stress], np.int64),
            "speaker": np.array([sp], np.int64), "emotion": np.array([emo], np.int64),
            "strength": np.array([strength], np.float32), "speed": np.array([1.0], np.float32),
            "noise_scale": np.array([noise_scale], np.float32)})
        return mel, f0, uv, dur[0]

    def vocode(self, mel, f0, uv):
        (wave,) = self.voc.run(None, {"mel": mel, "f0": f0, "uv": uv})
        return finish(wave[0])
