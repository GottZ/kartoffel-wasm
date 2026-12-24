"""End-to-end comparison of the browser's output with the original Python model.

    python3 -I test/e2e.py reference UPSTREAM_MODEL_DIR ONNX_DIR REFDIR
    python3 -I test/e2e.py compare UPSTREAM_MODEL_DIR BROWSERDIR REFDIR OUT.json [--whisper MODEL]

reference: the eight samples of the model card through the unmodified
KartoffelTinyVocaV6.synthesize (seed 1234, emotion_scale 1.0), twice with different vocoder noise
(torch.manual_seed 99 and 100), recording mel/f0/uv before the vocoder; plus the same through the
exported graphs with onnxruntime for Python and the upstream vocoder.onnx.

compare: for each sample, browser (test/e2e.cjs) against the reference: tokens, durations, frame
count, max |mel difference| before the vocoder, sample count, and log-mel distance of the final
signal. The vocoder adds random noise that cannot be fixed from outside (torch's randn_like in the
original, RandomNormalLike in vocoder.onnx), so the final-signal distance is judged against the
original's own run-to-run distance. With --whisper (faster-whisper, local), word error rates of
the browser and the Python output against the input text.

Gate: tokens, durations and frame counts equal; mel max |diff| <= 1e-3; sample counts equal; mean
log-mel distance browser/original at most 0.15 dB above the mean distance between two runs of the
original; with --whisper, the browser's mean WER no higher than the original's + 5 points.
"""

import json
import re
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
from kartoffel_ref import OnnxPipeline, for_whisper, load_upstream, mel_distance  # noqa: E402

G = "Ich kann es kaum glauben, dass wir das heute wirklich geschafft haben"
EXAMPLES = [
    (f"{G}.", "m10", "neutral"),
    (f"{G}!", "m10", "happy"),
    (f"{G}!", "m10", "angry"),
    (f"{G}.", "m10", "sad"),
    ("Das ist ja der absolute Wahnsinn, schau dir dieses Ergebnis auf deiner CPU an!", "f01", "excited"),
    ("Warte mal, hast du dieses seltsame Geräusch draußen im Wald auch gehört?", "f01", "fearful"),
    ("Moment mal — das ganze Modell hat wirklich nur fünfundzwanzig Megabyte und acht Emotionen?", "m22", "surprised"),
    ("Guten Morgen, hier ist die Zusammenfassung der wichtigsten Nachrichten des Tages aus Wissenschaft, "
     "Software und künstlicher Intelligenz.", "s01", "neutral"),
]
SEED = 1234
MEL_MAX = 1e-3
MELDIST_MARGIN = 0.15
WER_MARGIN = 5.0


def f32(path):
    return np.fromfile(path, dtype=np.float32)


def reference(upstream, onnx_dir, refdir):
    import torch

    torch.set_num_threads(1)
    refdir.mkdir(parents=True, exist_ok=True)
    m = load_upstream(upstream)
    from tiny_voca import text as tv_text

    o = OnnxPipeline(onnx_dir, upstream)
    captured = {}
    m.vocoder.register_forward_pre_hook(lambda _m, inp: captured.update(zip(("mel", "f0", "uv"), (t.clone() for t in inp))))
    for i, (text, voice, emotion) in enumerate(EXAMPLES):
        nn = f"{i:02d}"
        ph = tv_text.phonemize(text)
        torch.manual_seed(99)
        wav = m.synthesize(text, voice=voice, emotion=emotion, emotion_scale=1.0, seed=SEED)
        for k in ("mel", "f0", "uv"):
            captured[k][0].numpy().astype(np.float32).tofile(refdir / f"{nn}.{k}.f32")
        torch.manual_seed(100)
        wav2 = m.synthesize(text, voice=voice, emotion=emotion, emotion_scale=1.0, seed=SEED)
        sp, emo = m.cfg.speakers.index(voice), m.emotions.index(emotion)
        dur, mel_o, f0_o, uv_o = o.acoustic(list(ph.ids), list(ph.stress), sp, emo, 1.0, SEED, 1, m.default_noise_scale)
        wav_o = o.vocode(mel_o, f0_o, uv_o)
        wav.astype(np.float32).tofile(refdir / f"{nn}.wav.f32")
        wav2.astype(np.float32).tofile(refdir / f"{nn}.wav2.f32")
        wav_o.astype(np.float32).tofile(refdir / f"{nn}.ort.wav.f32")
        (refdir / f"{nn}.json").write_text(json.dumps({"text": text, "voice": voice, "emotion": emotion,
                                                        "ids": list(ph.ids), "stress": list(ph.stress),
                                                        "frames": int(captured["mel"].shape[1])}))
        print(nn, voice, emotion, len(wav) / 24000, "s", file=sys.stderr)


def words(text, normalizer):
    spoken = normalizer.normalize(text).lower()
    spoken = re.sub(r"[^\wäöüß]+", " ", spoken)
    return spoken.split()


def wer(ref, hyp):
    d = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        prev, d[0] = d[0], i
        for j, h in enumerate(hyp, 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (r != h))
            prev, d[j] = d[j], cur
    return 100.0 * d[len(hyp)] / max(1, len(ref))


def compare(upstream, browser, refdir, out, whisper_model=None):
    load_upstream(upstream)  # puts dizione on sys.path
    import dizione

    normalizer = dizione.default().normalizer
    asr = None
    if whisper_model:
        from faster_whisper import WhisperModel

        asr = WhisperModel(whisper_model, device="cpu", compute_type="int8", cpu_threads=4)

    def transcribe(wav):
        segments, _ = asr.transcribe(for_whisper(wav), language="de", beam_size=5,
                                     condition_on_previous_text=False)
        return " ".join(s.text.strip() for s in segments)

    rows = []
    for i in range(len(EXAMPLES)):
        nn = f"{i:02d}"
        b = json.loads((browser / f"{nn}.json").read_text())
        r = json.loads((refdir / f"{nn}.json").read_text())
        row = {"n": nn, "voice": r["voice"], "emotion": r["emotion"],
               "tokens_equal": b["ids"] == r["ids"] and b["stress"] == r["stress"],
               "frames": [b["frames"], r["frames"]]}
        mel_b, mel_r = f32(browser / f"{nn}.mel.f32"), f32(refdir / f"{nn}.mel.f32")
        if mel_b.size == mel_r.size:
            row["mel_max_abs"] = float(np.abs(mel_b - mel_r).max())
            row["f0_max_rel"] = float(np.max(np.abs(f32(browser / f"{nn}.f0.f32") - f32(refdir / f"{nn}.f0.f32"))
                                              / f32(refdir / f"{nn}.f0.f32")))
        wb, wr, wr2, wo = (f32(p) for p in (browser / f"{nn}.wav.f32", refdir / f"{nn}.wav.f32",
                                            refdir / f"{nn}.wav2.f32", refdir / f"{nn}.ort.wav.f32"))
        row["samples"] = [int(wb.size), int(wr.size)]
        row["seconds"] = round(wr.size / 24000, 3)
        row["melDist_browser"] = mel_distance(wr, wb)
        row["melDist_original_rerun"] = mel_distance(wr, wr2)
        row["melDist_ort_python"] = mel_distance(wr, wo)
        if asr:
            ref_words = words(EXAMPLES[i][0], normalizer)
            for key, wav in (("browser", wb), ("original", wr)):
                hyp = transcribe(wav)
                row[f"asr_{key}"] = hyp
                row[f"wer_{key}"] = wer(ref_words, words(hyp, normalizer))
        rows.append(row)
        print(json.dumps(row, ensure_ascii=False), file=sys.stderr)

    mean = lambda k: float(np.mean([r[k] for r in rows if k in r]))  # noqa: E731
    summary = {
        "examples": len(rows),
        "tokens_equal": sum(r["tokens_equal"] for r in rows),
        "frames_equal": sum(r["frames"][0] == r["frames"][1] for r in rows),
        "samples_equal": sum(r["samples"][0] == r["samples"][1] for r in rows),
        "mel_max_abs": max(r.get("mel_max_abs", float("inf")) for r in rows),
        "melDist_browser_mean": mean("melDist_browser"),
        "melDist_original_rerun_mean": mean("melDist_original_rerun"),
        "melDist_ort_python_mean": mean("melDist_ort_python"),
        "rows": rows,
    }
    gate = {
        "tokens": summary["tokens_equal"] == len(rows),
        "frames": summary["frames_equal"] == len(rows),
        "samples": summary["samples_equal"] == len(rows),
        "mel_max_abs<=1e-3": summary["mel_max_abs"] <= MEL_MAX,
        "melDist_within_0.15dB": summary["melDist_browser_mean"] <= summary["melDist_original_rerun_mean"] + MELDIST_MARGIN,
    }
    if asr:
        summary["wer_browser_mean"] = mean("wer_browser")
        summary["wer_original_mean"] = mean("wer_original")
        summary["whisper_model"] = whisper_model
        gate["wer"] = summary["wer_browser_mean"] <= summary["wer_original_mean"] + WER_MARGIN
    summary["gate"] = gate
    out.write_text(json.dumps(summary, indent=1, ensure_ascii=False))
    print(json.dumps({k: v for k, v in summary.items() if k != "rows"}, indent=1, ensure_ascii=False))
    return all(gate.values())


def main():
    cmd = sys.argv[1]
    if cmd == "reference":
        reference(Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4]))
    elif cmd == "compare":
        whisper = sys.argv[sys.argv.index("--whisper") + 1] if "--whisper" in sys.argv else None
        ok = compare(Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4]), Path(sys.argv[5]), whisper)
        sys.exit(0 if ok else 1)
    else:
        sys.exit("usage: e2e.py reference|compare …")


if __name__ == "__main__":
    main()
