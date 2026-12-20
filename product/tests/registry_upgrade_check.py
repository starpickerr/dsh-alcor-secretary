"""Update release archives through the official Desktop's native Versions card."""
import argparse
import base64
from contextlib import contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import shutil
import tarfile
from threading import Thread
from urllib.parse import unquote, urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

from fresh_profile_fixture import fresh_test_home, initialize_fresh
import official_desktop_check as desktop


def archive(path):
    with tarfile.open(path) as package:
        manifest = json.load(package.extractfile('package/package.json'))
    assert manifest.get('dsh', {}).get('bundle'), f'{path.name} must be a DSH bundle'
    with path.open('rb') as stream:
        integrity = base64.b64encode(hashlib.file_digest(stream, 'sha512').digest()).decode()
    return manifest, {'integrity': 'sha512-' + integrity}


@contextmanager
def registry(pairs):
    packages, files, dependencies = {}, {}, set()
    for older, newer in pairs:
        previous = None
        for index, path in enumerate((older, newer)):
            manifest, dist = archive(path)
            name, version = manifest['name'], manifest['version']
            if previous is None:
                assert name not in packages, f'Duplicate package: {name}'
                previous = name
            else:
                assert name == previous, 'Each pair must name the same package'
            versions = packages.setdefault(name, {})
            assert version not in versions, f'Duplicate version: {name}@{version}'
            route = f'/tarballs/{len(files)}.tgz'
            files[route] = path
            versions[version] = (manifest, dist, route, f'2025-01-0{index + 1}T00:00:00.000Z')
            dependencies.update(manifest.get('dependencies', {}))

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            route = unquote(urlsplit(self.path).path)
            name = route.removeprefix('/')
            if name in packages:
                versions = packages[name]
                document = {
                    'name': name,
                    'dist-tags': {'latest': next(reversed(versions))},
                    'versions': {
                        version: {**manifest, 'dist': {**dist, 'tarball': base + tarball}}
                        for version, (manifest, dist, tarball, _) in versions.items()
                    },
                    'time': {version: release for version, (_, _, _, release) in versions.items()},
                }
                payload = json.dumps(document).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
            elif route in files:
                path = files[route]
                self.send_response(200)
                self.send_header('Content-Type', 'application/octet-stream')
                self.send_header('Content-Length', str(path.stat().st_size))
                self.end_headers()
                with path.open('rb') as stream:
                    shutil.copyfileobj(stream, self.wfile)
            elif name in dependencies:
                self.send_response(307)
                self.send_header('Location', 'https://registry.npmjs.org' + urlsplit(self.path).path)
                self.end_headers()
            else:
                self.send_error(404)

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        base = f'http://127.0.0.1:{server.server_port}'
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield base, {name: tuple(versions) for name, versions in packages.items()}
        finally:
            server.shutdown()
            worker.join()


def native_update(page, name, version):
    plugins = page.get_by_role('button', name=re.compile(r'^(Plugins|插件)$'))
    sidebar = page.get_by_role('button', name=re.compile(r'^(Open sidebar|打开侧边栏)$', re.I))
    if not plugins.is_visible() and sidebar.is_visible():
        sidebar.click()
    plugins.click()
    card = page.locator(f'[data-plugin-package="{name}"]')
    card.get_by_role('button').first.click()
    panel = page.locator('[data-plugin-versions]')
    version_label = re.escape(version)
    summary = panel.get_by_role('button', name=re.compile(f'(可更新到 {version_label}|Update to {version_label} available)'))
    expect(summary).to_be_visible(timeout=30_000)
    summary.click()
    panel.locator(f'[data-plugin-version="{version}"]').get_by_role('button').click()
    dialog = page.get_by_role('dialog')
    dialog.get_by_role('button', name=re.compile(r'^(更新|Update)$')).click()
    outcome = dialog.locator('[data-plugin-update="done"]')
    expect(outcome).to_be_visible(timeout=120_000)
    expect(outcome.get_by_role('status')).to_have_text(re.compile(
        f'((已更新到|已安装) {version_label}|Updated to {version_label}|Installed {version_label})',
    ))


def installed(profile, name):
    manifest = profile / 'node_modules' / name / 'package.json'
    return json.loads(manifest.read_text())['version']


SECRETARY = '@starpickerr/dsh-alcor-secretary'
LEGACY_SECRETARY = '@alcor/secretary'


def business(page, domain, method, **arguments):
    return desktop.rpc(page, 'alcorOrganizer/business', {'request': {
        'domain': domain, 'method': method, 'arguments': arguments,
        **({'requestId': str(uuid4())} if method.startswith('create_') else {}),
    }})


def seed_records(page):
    task = business(page, 'tasks', 'create_todo', payload={'title': 'Synthetic retained task'})
    event = business(page, 'calendar', 'create_event', title='Synthetic retained event',
                     start_at='2026-12-03T09:00:00Z', end_at='2026-12-03T10:00:00Z')
    bill = business(page, 'bills', 'create_ledger', name='Synthetic retained bill', amount_minor=1234,
                    currency='CNY', entry_type='expense', occurred_at='2026-12-03T09:00:00Z')
    return task, event, bill


def check_records(page, records):
    task, event, bill = records
    assert any(row['id'] == task['id'] and row['title'] == task['title']
               for row in business(page, 'tasks', 'list_todos'))
    # EventKit handles are scoped to a worker and a particular version of an
    # occurrence. Re-read the original time window before resolving the handle.
    if event['id'].startswith('ek:'):
        matches = [row for row in business(page, 'calendar', 'list_events',
                   start=event['start_at'], end=event['end_at'], category_id=event['category_id'])
                   if row['id'] == event['id']]
        assert len(matches) == 1, 'Expected exactly one unchanged native calendar occurrence'
    saved_event = business(page, 'calendar', 'get_event', id=event['id'])
    assert all(saved_event[key] == event[key] for key in ('title', 'start_at', 'end_at'))
    saved = business(page, 'bills', 'get_ledger', id=bill['id'])
    assert (saved['name'], saved['amount_minor']) == (bill['name'], bill['amount_minor'])


def check_upgrade(pairs, legacy_secretary=None):
    desktop.verify_release()
    desktop.ARTIFACTS.mkdir(parents=True, exist_ok=True)
    with registry(pairs) as (url, versions), fresh_test_home('alcor-registry-upgrade-') as temporary, sync_playwright() as playwright:
        home = Path(temporary)
        profile = home / 'dsh/profiles/desktop'
        profile.mkdir(parents=True)
        initialize_fresh(temporary, home / 'dsh', profile)
        desktop.environment(home)
        (home / 'home/.npmrc').write_text(f'registry={url}/\n')
        records = None
        if legacy_secretary:
            manifest, _ = archive(legacy_secretary)
            assert manifest['name'] == LEGACY_SECRETARY and SECRETARY in versions
        with desktop.desktop(playwright, home, 'registry-baseline') as (page, errors):
            if legacy_secretary:
                result = desktop.rpc(page, 'pluginManager/installBundle', {'spec': str(legacy_secretary.resolve())})
                assert result['application'] in ('applied', 'restart-required'), result
            assert not errors, errors
        if legacy_secretary:
            with desktop.desktop(playwright, home, 'legacy-secretary-enabled') as (page, errors):
                records = seed_records(page)
                desktop.rpc(page, 'pluginManager/setBundleEnabled', {'name': LEGACY_SECRETARY, 'enabled': False})
                assert not errors, errors
        with desktop.desktop(playwright, home, 'registry-install') as (page, errors):
            for name, (older, _) in versions.items():
                result = desktop.rpc(page, 'pluginManager/installBundle', {
                    'spec': f'{name}@{older}', 'options': {'registry': url + '/', 'saveExact': True},
                })
                assert result['application'] in ('applied', 'restart-required'), result
            assert not errors, errors
        manifest_path = profile / 'package.json'
        initial = json.loads(manifest_path.read_text())
        assert all(initial['dependencies'][name] == older for name, (older, _) in versions.items())
        if legacy_secretary:
            assert initial['dependencies'][LEGACY_SECRETARY].startswith('file:')
            assert LEGACY_SECRETARY not in initial['dsh']['profile']['bundles']
        for name, (older, newer) in versions.items():
            assert installed(profile, name) == older
            phase = name.rsplit('/', 1)[-1]
            with desktop.desktop(playwright, home, f'registry-update-{phase}') as (page, errors):
                if name in (SECRETARY, LEGACY_SECRETARY):
                    if records is None:
                        records = seed_records(page)
                    check_records(page, records)
                native_update(page, name, newer)
                assert not errors, errors
            assert installed(profile, name) == newer
            final = json.loads(manifest_path.read_text())
            assert final['dependencies'][name] == newer, 'Package no longer uses its registry version'
            before_bundles = initial['dsh']['profile']['bundles']
            after_bundles = final['dsh']['profile']['bundles']
            # DSH re-enables the updated package at the end of the list.
            assert after_bundles.count(name) == 1
            assert [item for item in after_bundles if item != name] == [item for item in before_bundles if item != name]
            initial = final
            print(f'PASS: {name} {older} → {newer} via the native Versions card', flush=True)
        with desktop.desktop(playwright, home, 'registry-upgraded-restart') as (page, errors):
            bundles = desktop.rpc(page, 'pluginManager/listBundles')
            for name, (_, newer) in versions.items():
                assert any(bundle.get('name') == name and bundle.get('version') == newer
                           and bundle.get('enabled') and not bundle.get('error') for bundle in bundles), name
            if records is not None:
                check_records(page, records)
            assert not errors, errors
    print('PASS: updated bundles still enabled after restart; secretary task, calendar event and bill retained if tested')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pair', nargs=2, type=Path, action='append', required=True, metavar=('OLD', 'NEW'))
    parser.add_argument('--legacy-secretary', type=Path, help='Start with a local @alcor/secretary archive before the new-name pair')
    args = parser.parse_args()
    check_upgrade(args.pair, args.legacy_secretary)
