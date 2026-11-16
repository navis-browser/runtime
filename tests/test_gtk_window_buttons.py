# SPDX-License-Identifier: MPL-2.0
"""Exercise the prepared GTK window-button adapter under ASan/UBSan.

This native widget fixture does not establish packaged window commands,
desktop-theme mapping or human visual acceptance.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shlex
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--source', type=Path, default=ROOT / 'gecko')
parser.add_argument('--fixture', type=Path, default=ROOT / 'tests/gtk-window-buttons.cpp')
parser.add_argument('--output', type=Path)
parser.add_argument('--cxx', default='c++')
args = parser.parse_args()
temporary = None
if args.output:
    args.output.mkdir(parents=True, exist_ok=False)
else:
    temporary = tempfile.TemporaryDirectory(prefix='navis-gtk-window-controls-')
    args.output = Path(temporary.name)

header = args.source / 'widget/gtk/GtkWindowButtons.h'
binary = (args.output / 'gtk-window-buttons').resolve()
flags = shlex.split(subprocess.check_output(
    ['pkg-config', '--cflags', '--libs', 'gtk+-3.0'], text=True))
command = [*shlex.split(args.cxx), '-std=c++17', '-Wall', '-Wextra', '-Werror',
           '-Wno-deprecated-declarations', '-O1', '-g',
           '-fsanitize=address,undefined', '-fno-omit-frame-pointer',
           '-I', str(header.parent.resolve()), str(args.fixture.resolve()),
           '-o', str(binary), *flags]
receipt = {'source_sha256': hashlib.sha256(header.read_bytes()).hexdigest(),
           'fixture_sha256': hashlib.sha256(args.fixture.read_bytes()).hexdigest(),
           'native_widget': True, 'native_browser': False, 'checks': []}
env = {**os.environ, 'ASAN_OPTIONS': 'detect_leaks=0:abort_on_error=1',
       'G_DEBUG': 'fatal-warnings'}
for name, argv in [('compile', command),
                   ('run', ['xvfb-run', '-a', '-s', '-screen 0 800x600x24', str(binary)])]:
    result = subprocess.run(argv, env=env, capture_output=True, text=True, timeout=90)
    (args.output / (name + '.log')).write_text(result.stdout + result.stderr)
    receipt['checks'].append({'step': name, 'command': argv, 'returncode': result.returncode})
    receipt['passed'] = all(row['returncode'] == 0 for row in receipt['checks']) and name == 'run'
    (args.output / 'result.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(name, result.returncode, result.stdout, flush=True)
    if result.returncode:
        print(result.stderr, flush=True)
        raise SystemExit(result.returncode if result.returncode > 0 else 1)
