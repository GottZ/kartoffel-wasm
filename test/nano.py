"""Kartoffel-TinyVoca-Nano: the ONNX graphs and the page against the original PyTorch code.

    python3 -I test/nano.py graphs UPSTREAM_NANO_DIR ONNX_DIR CORPUS.jsonl TOKENS.jsonl OUT.json [--cases N] [--limit N]
    python3 -I test/nano.py reference UPSTREAM_NANO_DIR ONNX_DIR REFDIR
    python3 -I test/nano.py compare UPSTREAM_NANO_DIR BROWSERDIR REFDIR OUT.json [--whisper MODEL]

Both graphs draw random numbers inside, so runs with noise never repeat. The exact comparisons
therefore set the noise to zero on both sides: noise_scale 0 for acoustic.onnx, a copy of the
vocoder with its noise node replaced, and torch.randn giving zeros while the unmodified synthesize
runs. ONNX_DIR is build/onnx: the vocoder is the page's (tools/nano_vocoder.py), and graphs also
reports the distance of the published one. Everything else of synthesize stays as published, voiced_vowels and the fade-out
included.

graphs: 1. every token sequence of the corpus (voices, emotions and strengths take turns): tokens,
   durations, frame count, mel, f0 and uv of acoustic.onnx against synthesize. 2. N cases through
   the vocoder as well: SNR of the final signal without noise, and with noise the log-mel distance
   to synthesize next to the distance between two synthesize runs with different seeds.
   Gate: equal tokens; equal frame count except where a predicted duration sits on x.5; mel max
   |diff| <= 1e-3 where the durations are equal; SNR >= 40 dB; the mean log-mel distance at most
   0.15 dB above the original's own spread.

reference / compare: the same for the page. reference writes cases.json, which test/nano.cjs
   speaks in the browser: the model card's samples and every emotion on eight voices, plus
   strengths 0, 0.5 and 1.5. With --whisper (faster-whisper, local) also word error rates.
"""

import argparse
import json
import re
import sys
import time
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
from kartoffel_ref import for_whisper, mel_distance, snr  # noqa: E402
from nano_ref import EMOTIONS, NanoPipeline, Recorder, load_nano, silent_vocoder, without_noise  # noqa: E402

MEL_MAX = 1e-3
SNR_MIN = 40.0
MELDIST_MARGIN = 0.15
WER_MARGIN = 5.0
MAX_TOKENS, MAX_FRAMES = 512, 3000  # limits named in the model card

CARD = [
    ("Sechs Komma acht Millionen Parameter. Glasklare deutsche Stimmen — ganz ohne Cloud, direkt lokal auf deiner CPU.", "m10", "neutral"),
    ("Das kann doch nicht wahr sein!", "m10", "angry"),
    ("Vierundsiebzig Stimmen in nur sechsundzwanzig Megabyte — fünfzehnfach in Echtzeit auf einer einzigen CPU!", "f01", "neutral"),
    ("Ob Streaming, Podcast, Smartphone oder Laptop: Moderne Software braucht heute keine riesige Cloud mehr.", "m22", "neutral"),
    ("Tief im verwunschenen Wald, wo die Bäume uralte Geheimnisse flüsterten, lebte eine kleine Kartoffel, die alle Stimmen verstand.", "f29", "neutral"),
    ("Guten Morgen, hier ist die Zusammenfassung der wichtigsten Nachrichten des Tages aus Wissenschaft, Software und künstlicher Intelligenz.", "s01", "neutral"),
]
SENTENCES = [
    "Ich kann es kaum glauben, dass wir das heute wirklich geschafft haben!",
    "Der Zug nach Köln fährt um 9:30 Uhr von Gleis 12 ab.",
]
VOICES = ["f01", "f04", "f29", "m07", "m10", "m22", "s01", "s23"]


def read_jsonl(path):
    return [json.loads(line) for line in Path(path).read_text(encoding="utf-8").split("\n") if line]


def stat(rows, key):
    v = [r[key] for r in rows if key in r]
    return {"n": len(v), "min": min(v), "max": max(v), "mean": float(np.mean(v))} if v else None


def graphs(args):
    torch.set_num_threads(1)
    m = load_nano(args.upstream)
    from tiny_voca import text as tv_text

    rec = Recorder(m)
    o = NanoPipeline(args.upstream, args.onnx_dir / "nano-vocoder.onnx")
    published = NanoPipeline(args.upstream, args.upstream / "onnx" / "vocoder.onnx")
    voices = m.voices
    texts = {r["id"]: r["text"] for r in read_jsonl(args.corpus)}
    rows = [r for r in read_jsonl(args.tokens) if "ids" in r and len(r["ids"]) <= MAX_TOKENS]
    if args.limit:
        rows = rows[:args.limit]

    # 1. acoustic model over the whole corpus; the vocoder is left out here
    vocoder = m.vocoder.forward
    m.vocoder.forward = lambda mel, f0, uv: torch.zeros(1, mel.shape[1] * 256)
    sweep, tokens_wrong, tokens, too_long = [], 0, 0, 0
    started = time.perf_counter()
    for k, r in enumerate(rows):
        voice, emotion = k % len(voices), k % len(EMOTIONS)
        strength = [1.0, 0.0, 0.5, 1.25, 1.5][k % 5]
        ph = tv_text.phonemize(texts[r["id"]])
        tokens_wrong += list(ph.ids) != r["ids"] or list(ph.stress) != r["stress"]
        tokens += len(r["ids"])
        with without_noise():
            m.synthesize(texts[r["id"]], voice=voices[voice], emotion=EMOTIONS[emotion], strength=strength)
        if rec.mel.shape[0] > MAX_FRAMES:
            too_long += 1
        mel, f0, uv, dur = o.acoustic(r["ids"], r["stress"], voice, emotion, strength, noise_scale=0.0)
        row = {"id": r["id"], "voice": voices[voice], "emotion": EMOTIONS[emotion], "strength": strength,
               "frames": [int(rec.mel.shape[0]), int(mel.shape[1])],
               "durations_differ": int(np.sum(dur != rec.durations))}
        if row["durations_differ"] == 0 and mel.shape[1] == rec.mel.shape[0]:
            row["mel_max_abs"] = float(np.abs(mel[0] - rec.mel).max())
            row["f0_max_rel"] = float(np.max(np.abs(f0[0] - rec.f0) / rec.f0))
            row["uv_max_abs"] = float(np.abs(uv[0] - rec.uv).max())
        sweep.append(row)
        if k % 500 == 499:
            print(f"{k + 1}/{len(rows)} {time.perf_counter() - started:.0f} s", file=sys.stderr)
    m.vocoder.forward = vocoder
    differ = [r for r in sweep if r["durations_differ"]]
    print(f"sweep: {len(sweep)} sequences, {tokens} tokens, {len(differ)} with other durations, "
          f"{time.perf_counter() - started:.0f} s", file=sys.stderr)

    # 2. cases through the vocoder
    quiet = NanoPipeline(args.upstream, silent_vocoder(args.onnx_dir / "nano-vocoder.onnx", args.out.with_suffix(".silent-vocoder.onnx")))
    pool = [r for r in rows if 8 <= len(r["ids"]) <= 160]
    rng = np.random.default_rng(7)
    cases = []
    for c in range(args.cases):
        r = pool[int(rng.integers(len(pool)))]
        voice, emotion, strength = (c * 7) % len(voices), c % len(EMOTIONS), [1.0, 0.0, 0.7, 1.25, 1.5][c % 5]
        kw = {"voice": voices[voice], "emotion": EMOTIONS[emotion], "strength": strength}
        text = texts[r["id"]]
        with without_noise():
            wav_quiet = m.synthesize(text, **kw)
        mel, f0, uv, _ = quiet.acoustic(r["ids"], r["stress"], voice, emotion, strength, noise_scale=0.0)
        wav_onnx = quiet.vocode(mel, f0, uv)
        row = {"id": r["id"], **kw, "samples": [len(wav_quiet), len(wav_onnx)]}
        if len(wav_quiet) == len(wav_onnx):
            row["snr_db"] = snr(wav_quiet, wav_onnx)
        wav_a, wav_b = m.synthesize(text, seed=1234, **kw), m.synthesize(text, seed=4321, **kw)
        spectrum = o.acoustic(r["ids"], r["stress"], voice, emotion, strength)[:3]
        row["melDist_onnx"] = mel_distance(wav_a, o.vocode(*spectrum))
        row["melDist_published_vocoder"] = mel_distance(wav_a, published.vocode(*spectrum))
        row["melDist_original_rerun"] = mel_distance(wav_a, wav_b)
        cases.append(row)
        print(json.dumps(row), file=sys.stderr)

    summary = {
        "sequences": len(sweep), "tokens": tokens, "tokens_differ": tokens_wrong, "over_3000_frames": too_long,
        "voices": len({r["voice"] for r in sweep}), "durations_differ": differ,
        "mel_max_abs": stat(sweep, "mel_max_abs"), "f0_max_rel": stat(sweep, "f0_max_rel"), "uv_max_abs": stat(sweep, "uv_max_abs"),
        "cases": len(cases), "snr_db": stat(cases, "snr_db"),
        "melDist_onnx": stat(cases, "melDist_onnx"), "melDist_published_vocoder": stat(cases, "melDist_published_vocoder"),
        "melDist_original_rerun": stat(cases, "melDist_original_rerun"),
    }
    gate = {
        "tokens": tokens_wrong == 0,
        "durations: at most one frame off, in under 0.1 % of the tokens": sum(r["durations_differ"] for r in differ) < 1e-3 * tokens,
        "mel_max_abs<=1e-3": summary["mel_max_abs"]["max"] <= MEL_MAX,
        "snr>=40dB": len([r for r in cases if "snr_db" in r]) == len(cases) and summary["snr_db"]["min"] >= SNR_MIN,
        "melDist_within_0.15dB": summary["melDist_onnx"]["mean"] <= summary["melDist_original_rerun"]["mean"] + MELDIST_MARGIN,
    }
    summary["gate"] = gate
    args.out.write_text(json.dumps({**summary, "sweep_detail": sweep, "cases_detail": cases}, indent=1))
    print(json.dumps(summary, indent=1))
    sys.exit(0 if all(gate.values()) else 1)


def case_list():
    out = [{"text": t, "voice": v, "emotion": e, "strength": 1.0} for t, v, e in CARD]
    for i, voice in enumerate(VOICES):
        for emotion in EMOTIONS:
            out.append({"text": SENTENCES[i % 2], "voice": voice, "emotion": emotion, "strength": 1.0})
    for emotion in EMOTIONS[1:]:
        for strength in (0.0, 0.5, 1.5):
            out.append({"text": SENTENCES[0], "voice": "m10", "emotion": emotion, "strength": strength})
    return out


def reference(args):
    torch.set_num_threads(1)
    args.refdir.mkdir(parents=True, exist_ok=True)
    m = load_nano(args.upstream)
    from tiny_voca import text as tv_text

    rec = Recorder(m)
    o = NanoPipeline(args.upstream, args.onnx_dir / "nano-vocoder.onnx")
    cases = case_list()
    for i, c in enumerate(cases):
        nn = f"{i:02d}"
        kw = {k: c[k] for k in ("voice", "emotion", "strength")}
        ph = tv_text.phonemize(c["text"])
        with without_noise():
            m.synthesize(c["text"], **kw)
        for k in ("mel", "f0", "uv"):
            getattr(rec, k).astype(np.float32).tofile(args.refdir / f"{nn}.{k}.f32")
        c.update(ids=list(ph.ids), stress=list(ph.stress), durations=rec.durations.tolist(), frames=int(rec.mel.shape[0]))
        wav, wav2 = m.synthesize(c["text"], seed=1234, **kw), m.synthesize(c["text"], seed=4321, **kw)
        mel, f0, uv, _ = o.acoustic(c["ids"], c["stress"], m.voices.index(c["voice"]), EMOTIONS.index(c["emotion"]), c["strength"])
        for name, w in (("wav", wav), ("wav2", wav2), ("ort.wav", o.vocode(mel, f0, uv))):
            np.asarray(w, np.float32).tofile(args.refdir / f"{nn}.{name}.f32")
    (args.refdir / "cases.json").write_text(json.dumps(cases, ensure_ascii=False, indent=1))
    print(f"{len(cases)} cases")


def words(text, normalizer):
    return re.sub(r"[^\wäöüß]+", " ", normalizer.normalize(text).lower()).split()


def wer(ref, hyp):
    d = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        prev, d[0] = d[0], i
        for j, h in enumerate(hyp, 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (r != h))
            prev, d[j] = d[j], cur
    return 100.0 * d[len(hyp)] / max(1, len(ref))


def compare(args):
    load_nano(args.upstream)  # puts dizione on sys.path
    import dizione

    normalizer = dizione.default().normalizer
    asr = None
    if args.whisper:
        from faster_whisper import WhisperModel

        asr = WhisperModel(args.whisper, device="cpu", compute_type="int8", cpu_threads=4)
    f32 = lambda p: np.fromfile(p, dtype=np.float32)  # noqa: E731
    rows = []
    for i, c in enumerate(json.loads((args.refdir / "cases.json").read_text())):
        nn = f"{i:02d}"
        b = json.loads((args.browser / f"{nn}.json").read_text())
        row = {"n": nn, "voice": c["voice"], "emotion": c["emotion"], "strength": c["strength"],
               "tokens_equal": b["ids"] == c["ids"] and b["stress"] == c["stress"],
               "durations_equal": b["durations"] == c["durations"], "frames": [b["frames"], c["frames"]]}
        mel_b, mel_r = f32(args.browser / f"{nn}.mel.f32"), f32(args.refdir / f"{nn}.mel.f32")
        if mel_b.size == mel_r.size:
            f0_b, f0_r = f32(args.browser / f"{nn}.f0.f32"), f32(args.refdir / f"{nn}.f0.f32")
            row["mel_max_abs"] = float(np.abs(mel_b - mel_r).max())
            row["f0_max_rel"] = float(np.max(np.abs(f0_b - f0_r) / f0_r))
            row["uv_max_abs"] = float(np.abs(f32(args.browser / f"{nn}.uv.f32") - f32(args.refdir / f"{nn}.uv.f32")).max())
        wb = f32(args.browser / f"{nn}.wav.f32")
        wr, wr2, wo = (f32(args.refdir / f"{nn}.{k}.f32") for k in ("wav", "wav2", "ort.wav"))
        row.update(pieces=b["pieces"], samples=[int(wb.size), int(wr.size)], seconds=round(wb.size / 24000, 3),
                   rms=float(np.sqrt(np.mean(wb ** 2))), peak=float(np.abs(wb).max()), last_sample=float(abs(wb[-1])))
        if b["pieces"] == 1:  # otherwise the page speaks sentence by sentence, and the lengths differ by design
            row["melDist_browser"] = mel_distance(wr, wb)
            row["melDist_original_rerun"] = mel_distance(wr, wr2)
            row["melDist_ort_python"] = mel_distance(wr, wo)
        if asr:
            want = words(c["text"], normalizer)
            for key, wav in (("browser", wb), ("original", wr)):
                segments, _ = asr.transcribe(for_whisper(wav), language="de", beam_size=5, condition_on_previous_text=False)
                hyp = " ".join(s.text.strip() for s in segments)
                row[f"asr_{key}"], row[f"wer_{key}"] = hyp, wer(want, words(hyp, normalizer))
        rows.append(row)
        print(json.dumps(row, ensure_ascii=False), file=sys.stderr)
    single = [r for r in rows if r["pieces"] == 1]
    summary = {k: stat(rows, k) for k in ("mel_max_abs", "f0_max_rel", "uv_max_abs", "rms", "peak", "last_sample", "melDist_browser",
                                         "melDist_ort_python", "melDist_original_rerun", "wer_browser", "wer_original")}
    summary = {"cases": len(rows), **{k: v for k, v in summary.items() if v}}
    gate = {
        "tokens": all(r["tokens_equal"] for r in rows),
        "durations": all(r["durations_equal"] for r in rows),
        "mel_max_abs<=1e-3": all(r.get("mel_max_abs", 1) <= MEL_MAX for r in rows),
        "samples (one-sentence cases)": all(r["samples"][0] == r["samples"][1] for r in single),
        "melDist_within_0.15dB": summary["melDist_browser"]["mean"] <= summary["melDist_original_rerun"]["mean"] + MELDIST_MARGIN,
        "level": all(0.03 < r["rms"] < 0.4 and 0.9 < r["peak"] < 0.93 and r["last_sample"] < 1e-3 for r in rows),
    }
    if asr:
        gate["wer"] = summary["wer_browser"]["mean"] <= summary["wer_original"]["mean"] + WER_MARGIN
    summary["gate"] = gate
    args.out.write_text(json.dumps({**summary, "rows": rows}, ensure_ascii=False, indent=1))
    print(json.dumps(summary, indent=1))
    sys.exit(0 if all(gate.values()) else 1)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    p = sub.add_parser("graphs")
    for name in ("upstream", "onnx_dir", "corpus", "tokens", "out"):
        p.add_argument(name, type=Path)
    p.add_argument("--cases", type=int, default=74)
    p.add_argument("--limit", type=int, default=0, help="only the first N sequences of the corpus")
    p = sub.add_parser("reference")
    for name in ("upstream", "onnx_dir", "refdir"):
        p.add_argument(name, type=Path)
    p = sub.add_parser("compare")
    for name in ("upstream", "browser", "refdir", "out"):
        p.add_argument(name, type=Path)
    p.add_argument("--whisper", metavar="MODEL")
    args = ap.parse_args()
    {"graphs": graphs, "reference": reference, "compare": compare}[args.command](args)


if __name__ == "__main__":
    main()
