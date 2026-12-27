#!/usr/bin/env python3
"""Validate package structure and serialized source. This is NOT C# compilation."""
from __future__ import annotations
import argparse
import hashlib
import json
import re
from pathlib import Path
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
EXCLUDED = {'node_modules', 'build', '__pycache__', '.git', 'bin', 'obj', 'artifacts', '.local'}
TEXT_SUFFIXES = {'.cs','.ts','.js','.mjs','.json','.md','.py','.ps1','.cmd','.html','.css','.xaml','.csproj','.props','.slnx','.manifest','.txt'}

def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    errors: list[str] = []
    checks = 0
    required = ['README.md','START-HERE.md','START.cmd','build.ps1','TypingAssistant.slnx','global.json',
                'docs/VALIDATION.md','docs/LOCAL-HANDOFF.md','docs/WINDOWS-ACCEPTANCE.md',
                'contracts/catalog.schema.json','contracts/wire-envelope.schema.json','contracts/prompt-snapshot.schema.json',
                'src/Typing.Windows/App.xaml','src/Typing.Windows/AppHost.cs','src/Typing.Core/CompletionSession.cs',
                'src/Typing.NativeBridge/Program.cs','src/Typing.Providers/VaultClient.cs',
                'providers/prompt-vault-readonly/server.mjs','extension/edge/dist/manifest.json',
                'extension/edge/dist/content.js','extension/edge/dist/worker.js','extension/edge/dist/popup.js',
                'tests/Typing.Core.Tests/Program.cs','tests/provider/provider.test.mjs','tests/browser/run.py']
    for name in required:
        checks += 1
        if not (ROOT/name).is_file(): errors.append(f'Missing {name}')
    files = [p for p in ROOT.rglob('*') if p.is_file() and not any(x in EXCLUDED for x in p.relative_to(ROOT).parts)]
    for path in files:
        rel = path.relative_to(ROOT)
        checks += 1
        if path.is_symlink(): errors.append(f'Symbolic link not allowed: {rel}')
        try:
            if path.suffix == '.json':
                json.loads(path.read_text(encoding='utf-8'))
            elif path.suffix in {'.xaml','.csproj','.props','.slnx','.manifest'}:
                ET.parse(path)
            if path.suffix in TEXT_SUFFIXES:
                text = path.read_text(encoding='utf-8')
                if '\0' in text: errors.append(f'NUL in {rel}')
                if not text.endswith('\n'): errors.append(f'Missing final newline: {rel}')
            if path.suffix == '.md':
                for target in re.findall(r'\]\(([^)]+)\)',path.read_text()):
                    if re.match(r'^[a-zA-Z]+:', target) or target.startswith('#'): continue
                    destination = target.split('#',1)[0]
                    if destination and not (path.parent/destination).exists(): errors.append(f'Broken local link {rel} -> {target}')
        except (ValueError,UnicodeError,ET.ParseError) as exc: errors.append(f'{rel}: {exc}')
    try:
        manifest=json.loads((ROOT/'extension/edge/dist/manifest.json').read_text())
        checks += 3
        if manifest.get('manifest_version') != 3: errors.append('Expected MV3')
        if manifest.get('host_permissions'): errors.append('No blanket pregranted sites allowed')
        if manifest.get('incognito') != 'not_allowed': errors.append('Incognito policy changed')
        checks += 1
        if json.loads((ROOT/'extension/edge/manifest.json').read_text()) != manifest: errors.append('Built manifest differs from source')
    except (ValueError,FileNotFoundError) as exc: errors.append(str(exc))
    projects = list(ROOT.glob('src/*/*.csproj')) + list(ROOT.glob('tests/Typing.Core.Tests/*.csproj'))
    for project in projects:
        tree=ET.parse(project)
        for ref in tree.findall('.//ProjectReference'):
            checks += 1
            if not (project.parent/ref.attrib['Include']).is_file(): errors.append(f'Missing project reference in {project.name}')
    summary={'scope':'Source structure, JSON/XML syntax, links and entry points only; NOT C# compilation or native acceptance',
             'checks':checks,'status':'PASS' if not errors else 'FAIL','errors':errors,
             'sourceFilesExamined':len(files),'csharpCompilation':'NOT_RUN'}
    if args.output:
        args.output.parent.mkdir(parents=True,exist_ok=True)
        args.output.write_text(json.dumps(summary,indent=2)+'\n')
    print(json.dumps(summary,indent=2))
    return 1 if errors else 0

if __name__ == '__main__':
    raise SystemExit(main())
