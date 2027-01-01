"""Create a public Windows release archive after the portable build is verified."""
import hashlib
import json
import ssl
import sys
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parent.parent
if len(sys.argv) != 2:
    sys.exit('Usage: python scripts/package-release.py <freshly-built-portable-exe>')
exe = Path(sys.argv[1]).resolve()
if not exe.is_file() or exe.name != 'ICPC Monitoring 0.2.2.exe':
    sys.exit('Expected the freshly built ICPC Monitoring 0.2.2.exe')
manifest = root / 'work/public-deployment.json'
guide = root / 'docs/release-windows-vi.md'
outdir = root / 'work/release-v0.2.2'
outdir.mkdir(parents=True, exist_ok=True)
archive = outdir / 'ICPC-Monitoring-0.2.2-Windows.zip'


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


meta = json.loads(manifest.read_text(encoding='utf-8-sig'))
if (set(meta) != {'version', 'deploymentId', 'displayName', 'serverName', 'caCertificatePem', 'caFingerprint256'}
        or meta.get('version') != 1 or 'PRIVATE KEY' in meta.get('caCertificatePem', '')):
    sys.exit('Invalid public deployment manifest')
try:
    certificate = ssl.PEM_cert_to_DER_cert(meta['caCertificatePem'])
    fingerprint = hashlib.sha256(certificate).hexdigest()
except (ValueError, TypeError):
    sys.exit('Invalid public deployment certificate')
if fingerprint != meta['caFingerprint256']:
    sys.exit('Public deployment certificate fingerprint mismatch')
files = [(exe, exe.name), (manifest, 'deployment.json'), (guide, 'README-vi.md')]
hashes = {name: digest(path) for path, name in files}
checksums = ''.join(f'{hashes[name]}  {name}\n' for _, name in files)
with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as bundle:
    for path, name in files:
        bundle.write(path, name)
    bundle.writestr('SHA256SUMS.txt', checksums)
with zipfile.ZipFile(archive) as bundle:
    if set(bundle.namelist()) != {name for _, name in files} | {'SHA256SUMS.txt'}:
        sys.exit('Unexpected archive contents')
    for _, name in files:
        with bundle.open(name) as stream:
            h = hashlib.sha256()
            for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                h.update(chunk)
        if h.hexdigest() != hashes[name]:
            sys.exit(f'Archive verification failed: {name}')
(outdir / 'SHA256SUMS.txt').write_text(f'{digest(archive)}  {archive.name}\n', encoding='ascii')
print(f'Verified {archive}; deployment fingerprint {meta["caFingerprint256"]}')
