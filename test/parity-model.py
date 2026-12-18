"""Acoustic-model parity: the exported ONNX graphs against the original PyTorch model.

    python3 -I test/parity-model.py UPSTREAM_MODEL_DIR ONNX_DIR CORPUS.jsonl TOKENS.jsonl OUT.json
        [--cases N] [--max-durations N]

CORPUS.jsonl holds the texts ({"id", "text"}), TOKENS.jsonl the original front end's tokens for
them ({"id", "ids", "stress"}, from tools/reference_frontend.py).

1. Durations for every token sequence (voices, emotions and emotion_scale take turns): the
   original's computation (copied from KartoffelTinyVocaV6.synthesize) against encoder.onnx.
2. N cases (default 64) through the unmodified synthesize, across voices, emotions,
   emotion_scale 0..1.5, 1 and 2 flow steps and several seeds. A forward pre-hook on the PyTorch
   vocoder records mel, f0 and uv. The ONNX path draws the flow noise with the same seeded torch
   generator. Reported: max |mel difference|, max relative f0 difference, max |uv difference|;
   after the PyTorch vocoder with the same vocoder noise, the SNR of the ONNX path's signal
   against synthesize's; and for the upstream vocoder.onnx (its noise cannot be set from outside)
   the log-mel distance to synthesize, next to the distance between two synthesize runs that
   differ only in the vocoder's noise.

Gate (exit code 1 if missed): every case has the same frame count; mel max |diff| <= 1e-3;
SNR >= 40 dB; the mean log-mel distance of the upstream vocoder path is at most 0.15 dB above the
mean of the original's own run-to-run distance. Duration differences are listed, not gated: a
rounding at x.5 can tip either way with any change of float summation order.
"""

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
from kartoffel_ref import OnnxPipeline, load_upstream, mel_distance, normalize, snr  # noqa: E402

MEL_MAX = 1e-3
SNR_MIN = 40.0
MELDIST_MARGIN = 0.15


@torch.no_grad()
def torch_durations(m, ids, stress, sp, emo, scale):
    tokens = torch.tensor([ids])
    stress_t = torch.tensor([stress])
    lengths = torch.tensor([len(ids)])
    style = m._get_style(torch.tensor([sp]), torch.tensor([emo]), emotion_scale=scale)
    tm = torch.arange(tokens.shape[1])[None, :] < lengths[:, None]
    h = (m.tokens(tokens) + m.stress(stress_t)) * tm.unsqueeze(-1).float()
    for blk in m.encoder:
        h = blk(h, tm, style)
    dx = h.transpose(1, 2)
    for blk in m.dur_blocks:
        dx = blk(dx, style)
    dout = m.dur_head(dx.transpose(1, 2)).float()
    raw = torch.expm1(dout[..., 0].clamp(0.0, 5.5))
    present = m.phone_tokens[tokens] | (torch.sigmoid(dout[..., 1]) > 0.5)
    dur = (torch.where(present, raw.round().clamp_min(1.0), torch.zeros_like(raw)) * tm.float()).long()[0]
    return dur.numpy(), raw[0].numpy()


def read_jsonl(path):
    return [json.loads(line) for line in Path(path).read_text(encoding="utf-8").split("\n") if line]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("upstream", type=Path)
    ap.add_argument("onnx_dir", type=Path)
    ap.add_argument("corpus", type=Path)
    ap.add_argument("tokens", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--cases", type=int, default=64)
    ap.add_argument("--max-durations", type=int, default=0, help="limit the duration sweep (0 = all)")
    args = ap.parse_args()
    torch.set_num_threads(1)

    m = load_upstream(args.upstream)
    from tiny_voca import text as tv_text

    voices = list(m.cfg.speakers)
    usable = [i for i, v in enumerate(voices) if v != "f04"]
    emotions = list(m.emotions)
    o = OnnxPipeline(args.onnx_dir, args.upstream)
    texts = {r["id"]: r["text"] for r in read_jsonl(args.corpus)}
    rows = [r for r in read_jsonl(args.tokens) if "ids" in r and len(r["ids"]) <= 600]
    if args.max_durations:
        rows = rows[:args.max_durations]

    dur_mismatch, near_half, total_tokens = [], 0, 0
    started = time.perf_counter()
    for k, r in enumerate(rows):
        sp, emo = usable[k % len(usable)], k % len(emotions)
        scale = [0.0, 0.5, 1.0, 1.1, 1.5][k % 5]
        d_t, raw = torch_durations(m, r["ids"], r["stress"], sp, emo, scale)
        d_o = o.durations(r["ids"], r["stress"], sp, emo, scale)[2]
        total_tokens += len(d_t)
        near_half += int(np.sum(np.abs(raw - np.floor(raw) - 0.5) < 1e-4))
        if not np.array_equal(d_t, d_o):
            where = np.nonzero(d_t != d_o)[0].tolist()
            dur_mismatch.append({"id": r["id"], "voice": voices[sp], "emotion": emotions[emo], "scale": scale,
                                 "positions": where[:10], "torch": d_t[where[:10]].tolist(),
                                 "onnx": d_o[where[:10]].tolist(), "raw_torch": raw[where[:10]].tolist()})
    print(f"durations: {len(rows)} sequences, {total_tokens} tokens, {len(dur_mismatch)} differ, "
          f"{time.perf_counter() - started:.1f} s", file=sys.stderr)

    captured = {}

    def grab(_module, inputs):
        captured["mel"], captured["f0"], captured["uv"] = (t.detach().clone() for t in inputs)

    hook = m.vocoder.register_forward_pre_hook(grab)
    pool = [r for r in rows if 8 <= len(r["ids"]) <= 160]
    rng = np.random.default_rng(7)
    results = []
    for c in range(args.cases):
        r = pool[int(rng.integers(len(pool)))]
        sp = usable[(c * 7) % len(usable)]
        emo = c % len(emotions)
        scale = [0.0, 0.3, 0.7, 1.0, 1.25, 1.5][c % 6]
        steps = 2 if c % 8 == 7 else 1
        seed = int(rng.integers(0, 2**31 - 1)) if c % 2 else 1234
        text = texts[r["id"]]
        ph = tv_text.phonemize(text)
        tokens_ok = list(ph.ids) == r["ids"] and list(ph.stress) == r["stress"]
        voice, emotion = voices[sp], emotions[emo]
        torch.manual_seed(99)
        wav_t = m.synthesize(text, voice=voice, emotion=emotion, emotion_scale=scale, seed=seed, flow_steps=steps)
        mel_t, f0_t, uv_t = (captured[k][0].numpy() for k in ("mel", "f0", "uv"))
        torch.manual_seed(100)
        wav_t2 = m.synthesize(text, voice=voice, emotion=emotion, emotion_scale=scale, seed=seed, flow_steps=steps)
        _dur, mel_o, f0_o, uv_o = o.acoustic(r["ids"], r["stress"], sp, emo, scale, seed, steps, m.default_noise_scale)
        rec = {"id": r["id"], "voice": voice, "emotion": emotion, "scale": scale, "steps": steps, "seed": seed,
               "tokens_ok": tokens_ok, "frames_torch": int(mel_t.shape[0]), "frames_onnx": int(mel_o.shape[1])}
        if mel_o.shape[1] == mel_t.shape[0]:
            rec["mel_max_abs"] = float(np.abs(mel_o[0] - mel_t).max())
            rec["f0_max_rel"] = float(np.max(np.abs(f0_o[0] - f0_t) / f0_t))
            rec["uv_max_abs"] = float(np.abs(uv_o[0] - uv_t).max())
            with torch.no_grad():
                torch.manual_seed(99)
                wav_pv = m.vocoder(torch.from_numpy(mel_o), torch.from_numpy(f0_o), torch.from_numpy(uv_o))[0].numpy()
            rec["snr_db_torch_vocoder"] = snr(wav_t, normalize(wav_pv))
            wav_ov = o.vocode(mel_o, f0_o, uv_o)
            rec["samples"] = [int(len(wav_t)), int(len(wav_ov))]
            rec["melDist_db_upstream_vocoder"] = mel_distance(wav_t, wav_ov)
            rec["melDist_db_original_rerun"] = mel_distance(wav_t, wav_t2)
        results.append(rec)
        print(json.dumps(rec), file=sys.stderr)
    hook.remove()

    def stat(key):
        v = [r[key] for r in results if key in r]
        return {"n": len(v), "max": max(v), "min": min(v), "mean": float(np.mean(v))} if v else None

    summary = {
        "durations": {"sequences": len(rows), "tokens": total_tokens, "mismatched_sequences": len(dur_mismatch),
                      "raw_within_1e-4_of_half": near_half, "mismatches": dur_mismatch},
        "cases": len(results),
        "voices": len({r["voice"] for r in results}), "emotions": len({r["emotion"] for r in results}),
        "length_mismatch": sum(1 for r in results if r["frames_torch"] != r["frames_onnx"]),
        "tokens_mismatch": sum(1 for r in results if not r["tokens_ok"]),
        "mel_max_abs": stat("mel_max_abs"), "f0_max_rel": stat("f0_max_rel"), "uv_max_abs": stat("uv_max_abs"),
        "snr_db_torch_vocoder": stat("snr_db_torch_vocoder"),
        "melDist_db_upstream_vocoder": stat("melDist_db_upstream_vocoder"),
        "melDist_db_original_rerun": stat("melDist_db_original_rerun"),
        "cases_detail": results,
    }
    gate = {
        "same_frames": summary["length_mismatch"] == 0,
        "tokens": summary["tokens_mismatch"] == 0,
        "mel_max_abs<=1e-3": summary["mel_max_abs"]["max"] <= MEL_MAX,
        "snr>=40dB": summary["snr_db_torch_vocoder"]["min"] >= SNR_MIN,
        "upstream_vocoder_within_0.15dB": summary["melDist_db_upstream_vocoder"]["mean"]
        <= summary["melDist_db_original_rerun"]["mean"] + MELDIST_MARGIN,
    }
    summary["gate"] = gate
    args.out.write_text(json.dumps(summary, indent=1))
    print(json.dumps({k: v for k, v in summary.items() if k != "cases_detail"}, indent=1))
    sys.exit(0 if all(gate.values()) else 1)


if __name__ == "__main__":
    main()
