"""Real-time factor of the original on this machine: synthesize (PyTorch) and the exported graphs
with onnxruntime for Python, each with one and with four threads, over the eight model-card samples.

    python3 -I test/tempo.py UPSTREAM_MODEL_DIR ONNX_DIR OUT.json

Real-time factor = seconds of audio / seconds of computing (higher is faster). Each configuration
runs the samples once to warm up and then three times; the median of the three totals counts.
"""

import json
import platform
import sys
import time
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
from kartoffel_ref import OnnxPipeline, load_upstream  # noqa: E402

E2E = __import__("e2e")


def main():
    upstream, onnx_dir, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    m = load_upstream(upstream)
    from tiny_voca import text as tv_text

    results = {"cpu": platform.processor() or platform.machine(), "torch": torch.__version__}
    for threads in (1, 4):
        torch.set_num_threads(threads)
        o = OnnxPipeline(onnx_dir, upstream, threads=threads)

        def run_torch():
            audio = 0.0
            for text, voice, emotion in E2E.EXAMPLES:
                audio += len(m.synthesize(text, voice=voice, emotion=emotion, seed=1234)) / 24000
            return audio

        def run_onnx():
            audio = 0.0
            for text, voice, emotion in E2E.EXAMPLES:
                ph = tv_text.phonemize(text)
                _d, mel, f0, uv = o.acoustic(list(ph.ids), list(ph.stress), m.cfg.speakers.index(voice),
                                             m.emotions.index(emotion), 1.0, 1234, 1, m.default_noise_scale)
                audio += len(o.vocode(mel, f0, uv)) / 24000
            return audio

        for name, fn in (("pytorch", run_torch), ("onnxruntime", run_onnx)):
            fn()
            totals = []
            for _ in range(3):
                t = time.perf_counter()
                audio = fn()
                totals.append(time.perf_counter() - t)
            sec = float(np.median(totals))
            results[f"{name}_{threads}t"] = {"audio_s": audio, "compute_s": sec, "rtf": audio / sec}
            print(name, threads, f"{audio / sec:.1f}x realtime", file=sys.stderr)
    out.write_text(json.dumps(results, indent=1))
    print(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
