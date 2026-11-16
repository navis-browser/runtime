# SPDX-License-Identifier: MPL-2.0
"""Run Gecko's accuracy method with recorded provider/IPC peers under sanitizers.

This method fixture does not establish native provider selection, permissions,
web callbacks or process survival; replay those in the current packaged browser.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shlex
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--source', type=Path, default=ROOT / 'gecko')
parser.add_argument('--fixture', type=Path, default=ROOT / 'tests/geolocation-provider-absence.cpp')
parser.add_argument('--output', type=Path)
parser.add_argument('--cxx', default='c++')
args = parser.parse_args()
temporary = None
if args.output:
    args.output.mkdir(parents=True, exist_ok=False)
else:
    temporary = tempfile.TemporaryDirectory(prefix='navis-geolocation-provider-')
    args.output = Path(temporary.name)
source = args.source / 'dom/geolocation/Geolocation.cpp'
text = source.read_text()
methods = []
for signature in ('void nsGeolocationService::UpdateAccuracy(',
                  'NS_IMETHODIMP\nnsGeolocationService::NotifyError('):
    start = text.index(signature)
    opening = text.index('{', start)
    cursor, depth = opening + 1, 1
    while depth:
        depth += (text[cursor] == '{') - (text[cursor] == '}')
        cursor += 1
    methods.append(text[start:cursor])
generated = args.output / 'geolocation-accuracy.cpp'
generated.write_text(args.fixture.read_text().replace('// PRODUCTION_METHOD', '\n\n'.join(methods)))
binary = args.output / 'geolocation-accuracy'
command = [*shlex.split(args.cxx), '-std=c++20', '-Wall', '-Wextra', '-Werror',
           '-O1', '-g', '-fsanitize=address,undefined', '-fno-omit-frame-pointer',
           str(generated.resolve()), '-o', str(binary.resolve())]
receipt = {'source_sha256': hashlib.sha256(source.read_bytes()).hexdigest(),
           'fixture_sha256': hashlib.sha256(args.fixture.read_bytes()).hexdigest(),
           'generated_sha256': hashlib.sha256(generated.read_bytes()).hexdigest(),
           'native_browser': False, 'checks': []}
for name, argv in [('compile', command), ('run', [str(binary.resolve())])]:
    result = subprocess.run(argv, capture_output=True, text=True, timeout=90)
    (args.output / (name + '.log')).write_text(result.stdout + result.stderr)
    receipt['checks'].append({'step': name, 'command': argv, 'returncode': result.returncode})
    (args.output / 'result.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(name, result.returncode, result.stdout, flush=True)
    if result.returncode:
        print(result.stderr, flush=True)
        raise SystemExit(result.returncode if result.returncode > 0 else 1)
