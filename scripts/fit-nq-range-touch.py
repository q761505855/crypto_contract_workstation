"""Fit and check the bundled 3-class NQ model. Usage: python script.py samples.jsonl model.json report.json."""

import json
import os
import sys
from pathlib import Path

os.environ['OPENBLAS_NUM_THREADS'] = '1'
import numpy as np


CLASSES = ['up', 'range', 'down']


def softmax(logits, direction=None):
    if direction is not None:
        logits = logits.copy()
        logits[direction > 0, 2] = -np.inf
        logits[direction < 0, 0] = -np.inf
    exps = np.exp(logits - logits.max(axis=1, keepdims=True))
    return exps / exps.sum(axis=1, keepdims=True)


def log_loss(probs, labels):
    return -np.log(probs[np.arange(len(labels)), labels])


def fit(x, y, direction, price_count, price_penalty, flow_penalty):
    count, features = x.shape
    design = np.column_stack((np.ones(count), x))
    one_hot = np.eye(3)[y]
    penalties = np.array([0] + [price_penalty] * price_count + [flow_penalty] * (features - price_count))[:, None]
    curvature = .5 * np.linalg.eigvalsh(design.T @ design / count)[-1] + max(price_penalty, flow_penalty)
    weights = np.zeros((features + 1, 3))
    weights[0] = np.log(one_hot.mean(axis=0))
    extrapolated = weights.copy()
    for iteration in range(350):
        grad = design.T @ (softmax(design @ extrapolated, direction) - one_hot) / count + penalties * extrapolated
        updated = extrapolated - grad / curvature
        if np.max(np.abs(updated - weights)) < 1e-7:
            return updated
        extrapolated = updated + iteration / (iteration + 3) * (updated - weights)
        weights = updated
    return weights


def logits(x, weights):
    return x[:, :weights.shape[0] - 1] @ weights[1:] + weights[0]


def scores(probs, labels):
    actual = np.eye(3)[labels]
    return {
        'n': len(labels), 'logLoss': float(log_loss(probs, labels).mean()),
        'brier': float(np.square(probs - actual).sum(axis=1).mean()),
        'predicted': dict(zip(CLASSES, probs.mean(axis=0).tolist())),
        'observed': dict(zip(CLASSES, actual.mean(axis=0).tolist())),
    }


def reliability(probs, labels):
    bins = [0, .05, .10, .15, .20, .30, .50, .70, .85, 1.001]
    result = {}
    for i, (name, column) in enumerate(zip(CLASSES, probs.T)):
        result[name] = []
        for low, high in zip(bins, bins[1:]):
            use = (column >= low) & (column < high)
            if use.any():
                result[name].append({'n': int(use.sum()), 'averageProbability': float(column[use].mean()),
                                     'observed': float((labels[use] == i).mean())})
    return result


def paired_days(first, second, days):
    changes = first - second
    _, day_index = np.unique(days, return_inverse=True)
    counts = np.bincount(day_index)
    sums = np.bincount(day_index, weights=changes)
    samples = np.random.default_rng(128).integers(0, len(counts), (5000, len(counts)))
    differences = sums[samples].sum(axis=1) / counts[samples].sum(axis=1)
    return np.quantile(differences, [.025, .975]).tolist()


def main(samples_file, model_file, report_file):
    with open(samples_file, encoding='utf8') as f:
        metadata = json.loads(next(f))
        price_count = metadata['priceFeatureCount']
        archives = [json.loads(line) for line in f]

    features, targets, dates, observations = [], [], [], []
    for archive in archives:
        previous_bar = -1
        for row in archive['samples']:
            features.append(row['features'])
            targets.append(row['label'])
            dates.append(archive['day'])
            observations.append('firstTouch' if row['bar'] != previous_bar and row['age'] == 0 else row['stage'])
            previous_bar = row['bar']
    x, y, days, stages = np.array(features), np.array(targets), np.array(dates), np.array(observations)
    direction = x[:, metadata['directionIndex']]
    assert not np.any((direction > 0) & (y == 2)) and not np.any((direction < 0) & (y == 0))
    assert np.isfinite(x).all() and len(archives) == len({a['day'] for a in archives})
    assert 0 < price_count < x.shape[1] and set(y) == {0, 1, 2}
    # Penalties are selected in July/August. September is reserved for calibration.
    # October/November labels are only used for the final report.
    train = days < '2026-07-01'
    selection = (days >= '2026-07-01') & (days < '2026-09-01')
    calibration = (days >= '2026-09-01') & (days < '2026-10-01')
    test = days >= '2026-10-01'
    assert all(mask.any() for mask in (train, selection, calibration, test))
    average, scale = x[train].mean(axis=0), np.maximum(x[train].std(axis=0), 1e-6)
    standardized = np.clip((x - average) / scale, -5, 5)
    prior = np.bincount(y[train], minlength=3) / train.sum()

    models = {}
    for name, size in [('price', price_count), ('flow', x.shape[1])]:
        candidates = []
        for penalty in [.003, .015, .06]:
            for multiplier in ([1, 4, 16] if name == 'flow' else [1]):
                weights = fit(standardized[train, :size], y[train], direction[train], price_count, penalty, penalty * multiplier)
                values = logits(standardized[selection], weights)
                loss = log_loss(softmax(values, direction[selection]), y[selection]).mean()
                candidates.append((loss, penalty, multiplier, weights))
        selection_loss, penalty, multiplier, weights = min(candidates, key=lambda candidate: candidate[0])
        values = logits(standardized[calibration], weights)
        _, temperature = min((log_loss(softmax(values / t, direction[calibration]), y[calibration]).mean(), t)
                             for t in [.8, .9, 1, 1.1, 1.25])
        models[name] = (weights / temperature, {'selectionLogLoss': float(selection_loss), 'penalty': penalty,
                                               'flowPenaltyMultiplier': multiplier, 'temperature': temperature})

    # Bundle the order-flow variant requested for the chart. Its penalty is selected before calibration and testing.
    variant = 'flow'
    deployed, _ = models[variant]
    padded = np.zeros((x.shape[1] + 1, 3))
    padded[:len(deployed)] = deployed
    model = {'variant': variant, 'average': average.tolist(), 'scale': scale.tolist(),
             'intercept': padded[0].tolist(), 'coefficients': padded[1:].T.tolist()}
    model_file.write_text(json.dumps(model, indent=2) + '\n', encoding='utf8')

    probs = {name: softmax(logits(standardized[test], weights), direction[test]) for name, (weights, _) in models.items()}
    probs['constant'] = np.broadcast_to(prior, (int(test.sum()), len(prior)))
    path_prior = np.array([np.bincount(y[train & (direction == d)], minlength=3) for d in [-1, 0, 1]])
    path_prior = path_prior / path_prior.sum(axis=1, keepdims=True)
    probs['path'] = path_prior[direction[test].astype(int) + 1]
    splits = {}
    for name, mask in [('train', train), ('selection', selection), ('calibration', calibration), ('test', test)]:
        unique = np.unique(days[mask])
        splits[name] = {'days': len(unique), 'from': unique[0], 'to': unique[-1], 'snapshots': int(mask.sum())}
    labels = y[test]
    report = {
        'splits': splits, 'variant': variant, 'models': {name: data for name, (_, data) in models.items()},
        'test': {name: scores(p, labels) for name, p in probs.items()},
        'testByTiming': {}, 'heldOutReliability': reliability(probs[variant], labels),
        'flowMinusPriceTestLogLoss95ByDay': paired_days(log_loss(probs['flow'], labels), log_loss(probs['price'], labels), days[test]),
        'deployedMinusConstantTestLogLoss95ByDay': paired_days(log_loss(probs[variant], labels), log_loss(probs['constant'], labels), days[test]),
        'deployedMinusPathTestLogLoss95ByDay': paired_days(log_loss(probs[variant], labels), log_loss(probs['path'], labels), days[test]),
        'settledFromTicks': dict(zip(CLASSES, np.sum([archive['settled'] for archive in archives], axis=0).tolist())),
    }
    for stage in ['firstTouch', 'partial', 'last']:
        use = stages[test] == stage
        report['testByTiming'][stage] = {name: scores(p[use], labels[use]) for name, p in probs.items()}
    report_file.write_text(json.dumps(report, indent=2) + '\n', encoding='utf8')
    print(json.dumps({key: report[key] for key in ['splits', 'variant', 'models', 'test', 'flowMinusPriceTestLogLoss95ByDay',
                                                 'deployedMinusPathTestLogLoss95ByDay', 'settledFromTicks']}, indent=2))


if __name__ == '__main__':
    main(*(Path(value) for value in sys.argv[1:]))
