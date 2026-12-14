"""Convert complete historical NQ cash sessions to 5m HLC or 1m OHLC."""
import argparse
import json
from itertools import groupby
from pathlib import Path
from zipfile import ZipFile

import exchange_calendars as xc


def enq(archive, calendar):
    # Keep one cash session at a time. Discard sessions with missing, duplicated
    # or out-of-order minutes or mixed contracts. No forward filling.
    with ZipFile(archive) as z, z.open('ENQ.txt') as f:
        for key, lines in groupby(f, key=lambda line: line[:8]):
            if key < b'20170101':
                continue
            if key >= b'20260101':
                break
            date = key.decode()
            day = '-'.join((date[:4], date[4:6], date[6:]))
            if day not in calendar:
                continue
            size = calendar[day][1]
            bars, symbols, times = [], set(), []
            for line in lines:
                if not b'0830' <= line[9:13] < b'1500':
                    continue
                _, t, o, h, l, c, _, symbol = line.rstrip().split(b',')
                minute = int(t[:2]) * 60 + int(t[2:]) - 510
                if 0 <= minute < size:
                    symbols.add(symbol)
                    times.append(minute)
                    bars.append((float(o), float(h), float(l), float(c)))
            if times == list(range(size)) and len(symbols) == 1:
                yield day, bars


def main(archive, output, minute=False):
    schedule = xc.get_calendar('XNYS', start='2017-01-01', end='2025-12-31').schedule
    calendar = {str(k.date()): (int(row.open.timestamp()) * 1000, int((row.close-row.open).total_seconds() / 60))
                for k, row in schedule.iterrows()}
    sessions = []
    for day, bars in enq(archive, calendar):
        if any(not (0 < low <= close <= high and low <= o <= high) for o, high, low, close in bars):
            continue
        start, size = calendar[day]
        if minute:
            sessions.append(dict(day=day, open=start, ohlc=bars))
        else:
            groups = [bars[i:i + 5] for i in range(0, size, 5)]
            prices = [[max(x[1] for x in g), min(x[2] for x in g), g[-1][3]] for g in groups]
            sessions.append(dict(day=day, open=start, prices=prices))
    print('Sessions', len(sessions), 'excluded', sorted(calendar.keys() - {s['day'] for s in sessions}))
    output.write_text(json.dumps(sessions, separators=(',', ':')), encoding='utf8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('archive', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--minute', action='store_true', help='Keep 1m OHLC for intrabar comparisons')
    args = parser.parse_args()
    if args.output.suffix != '.json':
        parser.error('Output must be a .json file')
    main(args.archive, args.output, args.minute)
