"""Train the small conditional next-word model used by the scorer. Requires NumPy."""
import json
from collections import Counter
from pathlib import Path
import numpy as np

data = Path(__file__).resolve().parents[1] / "data"
calls = json.loads((data / "calls.json").read_text())
# Each example is a legal radio call. Prefer concise mid-over calls and
# a score update at the end of an over or after a wicket.
counts = Counter()
for outcome, endings in calls["endings"].items():
    for closing in (False, True):
        if closing and outcome in ("Nb", "Wd"):
            continue
        for i, start in enumerate(calls["openings"]):
            for j, end in enumerate(endings):
                for k, suffix in enumerate(calls["suffixes"]):
                    if k == 3 and not closing:
                        continue
                    weight = ([1, 2, 2, 9] if closing else
                              [1, 4, 4] if outcome == "W" else [9, 1, 1])[k]
                    if i == (0 if outcome in ("W", "Wd", "Nb") else 1 if outcome in ("4", "6") else 2):
                        weight *= 2
                    words = ["<start>", *(start+" "+end+" "+suffix).split(), "<end>"]
                    for prev, word in zip(words, words[1:]):
                        counts[outcome, int(closing), prev, word] += weight

words = sorted({w for *_, prev, word in counts for w in (prev, word)})
outcomes = list(calls["endings"])
v = len(words)
contexts = sorted({key[:3] for key in counts})
x = np.zeros((len(contexts), v + len(outcomes) + 1))
y = np.zeros((len(contexts), v))
for (outcome, closing, prev, word), n in counts.items():
    row = contexts.index((outcome, closing, prev))
    x[row, words.index(prev)] = x[row, v+outcomes.index(outcome)] = 1
    x[row, -1] = closing
    y[row, words.index(word)] += n
y /= y.sum()
rng = np.random.default_rng(11)
params = [rng.normal(0, .1, shape) for shape in ((x.shape[1], 16), (16, v))]
m, r = [np.zeros_like(p) for p in params], [np.zeros_like(p) for p in params]
for step in range(1, 301):
    h = np.tanh(x @ params[0])
    logits = h @ params[1]
    prob = np.exp(logits - logits.max(axis=1, keepdims=True))
    prob /= prob.sum(axis=1, keepdims=True)
    grad = prob * y.sum(axis=1, keepdims=True) - y
    grads = [x.T @ ((grad @ params[1].T) * (1-h*h)), h.T @ grad]
    for i, g in enumerate(grads):
        m[i] = .9*m[i] + .1*g
        r[i] = .999*r[i] + .001*g*g
        params[i] -= .04 * (m[i]/(1-.9**step)) / (np.sqrt(r[i]/(1-.999**step)) + 1e-8)
    if step in (1, 300):
        print("step",step,"training cross entropy",float(-(y*np.log(prob)).sum()))
model = dict(words=words, outcomes=outcomes, inputs=params[0].round(5).tolist(),
             outputs=params[1].T.round(5).tolist())
(data / "language.json").write_text(json.dumps(model, separators=(',',':'))+'\n')
