#!/usr/bin/env python3
"""Render the 1.5 pet features from a packaged app, using fixtures and isolated settings only."""
import argparse
import json
import os
from pathlib import Path
import plistlib
import subprocess
import tempfile

p = argparse.ArgumentParser()
p.add_argument('app', type=Path)
p.add_argument('--report-dir', type=Path, required=True)
a = p.parse_args()
bundle = a.app.resolve()
report = a.report_dir.resolve()
report.mkdir(parents=True, exist_ok=True)
info = plistlib.loads((bundle / 'Contents/Info.plist').read_bytes())
exe = bundle / 'Contents/MacOS' / info['CFBundleExecutable']
cases = {
    'music-rock': {'MC_MEDIA_TEST': 'rock'},
    'music-classical': {'MC_MEDIA_TEST': 'classical'},
    'music-paused': {'MC_MEDIA_TEST': 'paused'},
    'shake': {'MC_PET_TEST': 'act:dizzy'},
    'fullscreen-squish': {'MC_PET_TEST': 'act:squish'},
    'speed-glow': {'MC_PET_TEST': 'glow3'},
    'comfy': {'MC_PET_TEST': 'comfy'},
    'health': {'MC_HEALTH_DEMO': '1', 'MC_SHOTS_ONLY': 'collapsed,overview'},
    'pet-only-hover': {'hideSidesUntilHover': True, 'MC_SHOTS_ONLY': 'collapsed,hover'},
}
for name, fixture in cases.items():
    folder = report / name
    folder.mkdir(exist_ok=True)
    for old in ['done.txt', 'collapsed.png', 'hover.png', 'overview.png']:
        (folder / old).unlink(missing_ok=True)
    with tempfile.TemporaryDirectory(prefix='mc-pet-fixture-') as profile:
        settings = {'openAtLogin': False, 'healthChecks': name == 'health', 'typingMeter': False,
                    'hideSidesUntilHover': fixture.get('hideSidesUntilHover', False)}
        (Path(profile) / 'settings.json').write_text(json.dumps(settings))
        env = {**os.environ, 'MC_SETTINGS_DIR': profile, 'MC_NO_AI': '1', 'MC_NO_LOGIN': '1',
               'MC_DIAG': '1', 'MC_MEDIA_TEST': 'paused', 'MC_SHOTS': str(folder),
               'MC_SHOTS_ONLY': 'collapsed', 'MC_SHOTS_WAIT': '2', 'MC_DEV_QUIT_AFTER': '9',
               **{k: v for k, v in fixture.items() if k.startswith('MC_')}}
        with (folder / 'launch.log').open('w') as log:
            result = subprocess.run([str(exe)], env=env, stdout=log, stderr=subprocess.STDOUT, timeout=25)
        assert result.returncode == 0, name
        assert (folder / 'done.txt').exists(), name
        for screen in env['MC_SHOTS_ONLY'].split(','):
            data = (folder / f'{screen}.png').read_bytes()
            assert data.startswith(b'\x89PNG\r\n\x1a\n') and len(data) > 1000, (name, screen)
        print(f'PASS render {name}', flush=True)
(report / 'result.json').write_text(json.dumps({'passed': True, 'cases': list(cases),
    'fixtures_only': True, 'typing_capture': False, 'ai_requests': False}, indent=2) + '\n')
