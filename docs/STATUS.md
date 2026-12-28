# Typing Assistant · Current scope

Insert reusable snippets and exact names through a local Windows companion and an optional Edge extension.

The optional Edge extension requires the Windows companion. Check per-site permissions in a separate profile and keep personal snippets outside the checkout.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../fixtures/catalog.json). Compare the observed result with the expected behavior before relying on it.

Use the SDK feature band in `global.json`. Building the solution does not install the browser companion.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Test references

- [`tests/Typing.Core.Tests/MatcherBenchmark.cs`](../tests/Typing.Core.Tests/MatcherBenchmark.cs)
- [`tests/Typing.Core.Tests/Program.cs`](../tests/Typing.Core.Tests/Program.cs)
- [`tests/Typing.Providers.Tests/Program.cs`](../tests/Typing.Providers.Tests/Program.cs)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.

## Check the Edge package

With Node and npm installed, run from the repository root.

```sh
npm --prefix extension/edge ci --ignore-scripts
node tools/build-extension.mjs
python tools/verify-source.py
```

The verifier reads generated files from `extension/edge/dist`. It checks the package structure and serialized files. Test site permission removal and [recovery](RECOVERY.md) in a disposable profile separately.
