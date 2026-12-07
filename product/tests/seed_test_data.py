"""Generate reproducible Alcor test data without reading or writing a Profile."""

import argparse
from datetime import date, timedelta
import json
import re


DOMAINS = ('tasks', 'calendar', 'bills', 'knowledge')


def actions(tag, count, domains=DOMAINS):
    """Yield organizer requests in dependency order; folders precede their notes."""
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,40}', tag):
        raise ValueError('tag must contain 1–40 ASCII letters, digits, hyphens or underscores')
    if not 1 <= count <= 1000:
        raise ValueError('count per domain must be between 1 and 1000')

    collection = f'合成资料-{tag}'
    if 'knowledge' in domains:
        yield dict(domain='knowledge', method='create_folder', arguments={'name': collection})
    for i in range(count):
        key = f'{tag}-{i}'
        day = date(2026, 12, 1) + timedelta(days=i)
        records = {
            'tasks': ('create_todo', dict(payload={'title': f'合成事务 {key}'})),
            'calendar': ('create_event', dict(title=f'合成日程 {key}',
                         start_at=f'{day}T09:00:00Z', end_at=f'{day}T10:00:00Z')),
            'bills': ('create_ledger', dict(id=f'fixture-{key}', name=f'合成账单 {key}',
                      amount_minor=500 + i, currency='USD' if i % 2 else 'CNY',
                      entry_type='expense', occurred_at=f'{day}T12:00:00Z')),
            'knowledge': ('create_note', dict(title=f'合成资料 {key}', text=f'# {key}\n', collection=collection)),
        }
        for domain in domains:
            method, arguments = records[domain]
            yield dict(domain=domain, method=method, arguments=arguments)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tag', required=True, help='distinct label for each test device or batch')
    parser.add_argument('--count', type=int, default=6, help='records per domain (default: 6)')
    options = parser.parse_args()
    try:
        requests = list(actions(options.tag, options.count))
    except ValueError as error:
        parser.error(str(error))
    print(json.dumps(requests, indent=2))


if __name__ == '__main__':
    main()
