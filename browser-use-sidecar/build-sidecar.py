# Builds the PyInstaller one-file bundle: dist/browser-use-sidecar/browser-use-sidecar.exe
# Windows-first (the app is Windows-only).
#
# Usage:
#   cd browser-use-sidecar
#   py -m venv .venv
#   .venv\Scripts\pip install -r requirements.txt pyinstaller==6.11.1
#   .venv\Scripts\python build-sidecar.py
#
# Output lands at ../dist/browser-use-sidecar/browser-use-sidecar.exe — the
# path src/main/drivers/browser-use-driver.ts probes.

import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / 'dist' / 'browser-use-sidecar'


def main() -> int:
    exe = OUT / 'browser-use-sidecar.exe'
    if exe.exists():
        exe.unlink()
    OUT.mkdir(parents=True, exist_ok=True)
    cmd = [
        sys.executable, '-m', 'PyInstaller',
        '--onefile',
        '--name', 'browser-use-sidecar',
        '--distpath', str(OUT),
        '--workpath', str(HERE / '.build-work'),
        '--specpath', str(HERE / '.build-work'),
        '--hidden-import', 'greenlet',
        '--clean',
        str(HERE / 'sidecar' / 'main.py'),
    ]
    print(' '.join(cmd))
    subprocess.check_call(cmd)
    if not exe.exists():
        print('ERROR: build finished but the exe is missing', file=sys.stderr)
        return 1
    print(f'OK: {exe}')
    return 0


if __name__ == '__main__':
    if shutil.which(sys.executable) is None:
        print('python not found', file=sys.stderr)
        sys.exit(1)
    sys.exit(main())
