# Typing Assistant

**Developer tool** · Source under review

Insert reusable snippets and exact names through a local Windows companion and an optional Edge extension.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Try a small example

Start with [`fixtures/catalog.json`](fixtures/catalog.json).

Test one entry in a blank editor. Check cancellation before enabling optional site grants. See [setup](START-HERE.md) and [catalog recovery](docs/RECOVERY.md).

## Scope and data

The optional Edge extension requires the Windows companion. Check per-site permissions in a separate profile and keep personal snippets outside the checkout.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use the .NET SDK specified in [global.json](global.json) on Windows. Start in a clean checkout at the repository root.

```sh
dotnet build TypingAssistant.slnx -c Release
```

Use the SDK feature band in `global.json`. Building the solution does not install the browser companion.

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[Source-available evaluation](LICENSE) applies to the original project material. Third-party components retain their own terms.
