"""Nano's published vocoder with the phase of its excitation summed in float64.

    python3 -I tools/nano_vocoder.py UPSTREAM_NANO_DIR OUT.onnx

The vocoder adds up f0 / sample rate, sample by sample, to get the phase of its sine excitation.
torch.cumsum keeps a float64 running sum for float32 input; ONNX CumSum on float32 keeps a float32
one, whose rounding error grows with the length of the sentence: after ten seconds the pitch of the
excitation is off by up to 13 cents. Two Cast nodes around CumSum give the original's sum back.
Weights and every other node stay as published.
"""

import sys

import onnx
from onnx import TensorProto, helper


def sum_phase_in_float64(model):
    nodes, found = [], 0
    for n in model.graph.node:
        if n.op_type != "CumSum":
            nodes.append(n)
            continue
        found += 1
        x, y = n.input[0], n.output[0]
        nodes += [
            helper.make_node("Cast", [x], [x + "__f64"], name=n.name + "__to_f64", to=TensorProto.DOUBLE),
            helper.make_node("CumSum", [x + "__f64", n.input[1]], [y + "__f64"], name=n.name),
            helper.make_node("Cast", [y + "__f64"], [y], name=n.name + "__to_f32", to=TensorProto.FLOAT),
        ]
    if found != 1:
        raise SystemExit(f"expected one CumSum in the vocoder, found {found}")
    del model.graph.node[:]
    model.graph.node.extend(nodes)
    onnx.checker.check_model(model)
    return model


if __name__ == "__main__":
    onnx.save(sum_phase_in_float64(onnx.load(f"{sys.argv[1]}/onnx/vocoder.onnx")), sys.argv[2])
