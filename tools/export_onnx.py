"""Export the Kartoffel-TinyVoca-v0.6 acoustic model to ONNX for onnxruntime-web.

    python3 -I tools/export_onnx.py UPSTREAM_MODEL_DIR OUT_DIR [--fp32]

The acoustic part of KartoffelTinyVocaV6.synthesize becomes three graphs; the
upstream vocoder (onnx/vocoder.onnx) is used as it is.

  encoder.onnx   tokens[1,T] i64, stress[1,T] i64, voice[1] i64, emotion[1] i64,
                 emotion_scale[1] f32
                 -> h[1,T,224], style[1,224], durations[T] i64
  decoder.onnx   h, style, durations, noise[1,N,80] f32, noise_scale[1] f32
                 -> x[1,N,80] (flow start), ac[1,N,224], f0[1,N], uv[1,N]
                 with N = max(1, sum(durations)); the caller draws the noise
  flow.onnx      x[1,N,80], t[1], dt[1], ac, style -> x + dt * velocity(x, t)

Nothing is random inside the graphs: the flow noise (torch.randn with a seeded
generator in the original) comes in as an input, so the browser can draw the
same numbers for the same seed. The caller runs flow.onnx `steps` times
(t = s/steps, dt = 1/steps) and forms mel = 5 x - 5, as synthesize does.

Weights: model.safetensors holds fp16 tensors and synthesize computes in fp32
(`v.float()`). The graphs store every weight that is exactly representable in
fp16 as fp16 and cast it to fp32 once (onnxruntime folds the casts when the
session is created), so the arithmetic is fp32 on the published values.
"""

import math
import sys
from pathlib import Path

import numpy as np
import onnx
import torch
from onnx import helper, numpy_helper
from torch import nn


def load(upstream):
    sys.path.insert(0, str(upstream))
    sys.path.insert(0, str(upstream / "src"))
    from kartoffel_tinyvoca_v6 import KartoffelTinyVocaV6

    return KartoffelTinyVocaV6.from_pretrained(str(upstream), device="cpu", frontend="own").eval()


class Encoder(nn.Module):
    def __init__(self, m):
        super().__init__()
        self.m = m

    def forward(self, tokens, stress, voice, emotion, emotion_scale):
        m = self.m
        base = m.style_mlp(m.voices(voice))
        delta = m.emotion_mlp(m.emotion_emb(emotion)) - m.emotion_mlp(m.emotion_emb(torch.zeros_like(emotion)))
        style = base + emotion_scale[:, None] * delta
        tm = torch.ones_like(tokens, dtype=torch.bool)
        h = m.tokens(tokens) + m.stress(stress)
        for blk in m.encoder:
            h = blk(h, tm, style)
        dx = h.transpose(1, 2)
        for blk in m.dur_blocks:
            dx = blk(dx, style)
        dout = m.dur_head(dx.transpose(1, 2)).float()
        raw = torch.exp(dout[..., 0].clamp(0.0, 5.5)) - 1.0  # no Expm1 in ONNX
        present = m.phone_tokens[tokens] | (torch.sigmoid(dout[..., 1]) > 0.5)
        dur = torch.where(present, raw.round().clamp_min(1.0), torch.zeros_like(raw)).long()[0]
        return h, style, dur


class Decoder(nn.Module):
    def __init__(self, m):
        super().__init__()
        self.m = m

    def forward(self, h, style, dur, noise, noise_scale):
        m = self.m
        count = dur.shape[0]
        ends = torch.cumsum(dur, dim=0)
        n = noise.shape[1]
        frames = torch.arange(n, dtype=torch.int64)
        idx = (frames[:, None] >= ends[None, :]).sum(dim=-1).clamp_max(count - 1)
        fr = h[0].index_select(0, idx).unsqueeze(0)
        starts = (ends - dur).index_select(0, idx).float()
        span = dur.index_select(0, idx).float().clamp_min(1.0)
        rel = (frames.float() - starts) / span
        pos = torch.stack((rel, 1.0 - rel, torch.sin(math.pi * rel), torch.log(span + 1.0) / 4.0), dim=-1).unsqueeze(0)
        fr = fr + m.pos_proj(pos)
        fm = torch.ones(fr.shape[:2], dtype=torch.bool)
        ph_h = fr
        for blk in m.prosody_blocks:
            ph_h = blk(ph_h, fm, style)
        prosody = m.prosody_head(ph_h)
        uv_soft = torch.sigmoid(prosody[..., 1])
        cond = torch.stack((prosody[..., 0].clamp(-2.0, 1.5), uv_soft, prosody[..., 2].clamp(-4.5, 3.0)), dim=-1)
        ac = ph_h + m.prosody_proj(cond)
        for blk in m.decoder:
            ac = blk(ac, fm, style)
        x_base = m.mel_head(ac)
        x = x_base + noise_scale * noise
        f0 = (m.cfg.pitch_reference_hz * torch.exp(prosody[..., 0])).clamp(m.cfg.f0_min, m.cfg.f0_max)
        return x, ac, f0, uv_soft


class FlowStep(nn.Module):
    def __init__(self, m):
        super().__init__()
        self.flow = m.flow

    def forward(self, x, t, dt, ac, style):
        return x + dt * self.flow.velocity(x, t, ac, style)


def export(module, args, path, input_names, output_names, dynamic_axes):
    torch.onnx.export(module, args, str(path), input_names=input_names, output_names=output_names,
                      dynamic_axes=dynamic_axes, opset_version=17, dynamo=False, do_constant_folding=True)


def store_fp16(path):
    """Keep fp16-exact fp32 initializers as fp16 plus one Cast node each."""
    model = onnx.load(str(path))
    graph = model.graph
    keep, casts, converted = [], [], 0
    for init in graph.initializer:
        arr = numpy_helper.to_array(init)
        if arr.dtype == np.float32 and arr.size >= 16 and np.array_equal(arr.astype(np.float16).astype(np.float32), arr):
            half = numpy_helper.from_array(arr.astype(np.float16), init.name + "__fp16")
            keep.append(half)
            casts.append(helper.make_node("Cast", [half.name], [init.name], to=onnx.TensorProto.FLOAT,
                                          name=init.name + "__cast"))
            converted += 1
        else:
            keep.append(init)
    del graph.initializer[:]
    graph.initializer.extend(keep)
    nodes = list(graph.node)
    del graph.node[:]
    graph.node.extend(casts + nodes)
    onnx.checker.check_model(model)
    onnx.save(model, str(path))
    return converted


@torch.no_grad()
def main():
    upstream, out = Path(sys.argv[1]), Path(sys.argv[2])
    keep_fp32 = "--fp32" in sys.argv[3:]
    out.mkdir(parents=True, exist_ok=True)
    torch.manual_seed(0)
    m = load(upstream)
    dim = m.dim
    T, N = 23, 71
    tokens = torch.randint(5, 73, (1, T))
    stress = torch.randint(0, 3, (1, T))
    voice, emotion = torch.tensor([33]), torch.tensor([2])
    scale = torch.tensor([1.1])
    with torch.no_grad():
        h, style, dur = Encoder(m)(tokens, stress, voice, emotion, scale)
    dur = torch.full((T,), 3, dtype=torch.int64)
    dur[0] = 0
    N = int(dur.sum())
    noise = torch.randn(1, N, 80)

    export(Encoder(m), (tokens, stress, voice, emotion, scale), out / "encoder.onnx",
           ["tokens", "stress", "voice", "emotion", "emotion_scale"], ["h", "style", "durations"],
           {"tokens": {1: "T"}, "stress": {1: "T"}, "h": {1: "T"}, "durations": {0: "T"}})
    export(Decoder(m), (h.detach(), style.detach(), dur, noise, torch.tensor([0.08])), out / "decoder.onnx",
           ["h", "style", "durations", "noise", "noise_scale"], ["x", "ac", "f0", "uv"],
           {"h": {1: "T"}, "durations": {0: "T"}, "noise": {1: "N"}, "x": {1: "N"}, "ac": {1: "N"},
            "f0": {1: "N"}, "uv": {1: "N"}})
    ac = torch.randn(1, N, dim)
    export(FlowStep(m), (noise, torch.tensor([0.0]), torch.tensor([1.0]), ac, style.detach()), out / "flow.onnx",
           ["x", "t", "dt", "ac", "style"], ["x_next"],
           {"x": {1: "N"}, "ac": {1: "N"}, "x_next": {1: "N"}})
    for name in ("encoder", "decoder", "flow"):
        path = out / f"{name}.onnx"
        before = path.stat().st_size
        n = 0 if keep_fp32 else store_fp16(path)
        print(f"{name}.onnx: {before} -> {path.stat().st_size} bytes, {n} initializers stored as fp16")


if __name__ == "__main__":
    main()
