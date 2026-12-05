# gladys-smart-me

Unofficial [Gladys Assistant](https://gladysassistant.com) external integration
for **smart-me** electricity meters (Switzerland), through the official
smart-me cloud API (`api.smart-me.com`), read-only: power, a guarded
consumption index for the energy monitoring, tariff registers, export,
power and voltage per phase. Not affiliated with smart-me.

**Never tested with a real device** nor a real smart-me account: it was built
from the official OpenAPI description of the API
(`https://api.smart-me.com/swagger/v1/swagger.json`), against a fake server
that answers as that description says.

- User guide: [docs/en.md](docs/en.md), [docs/fr.md](docs/fr.md)
- Changes: [CHANGELOG.md](CHANGELOG.md)
- Contributing and architecture: [CLAUDE.md](CLAUDE.md)
- Open points and decisions: [TODO.md](TODO.md)
- Security: [SECURITY.md](SECURITY.md)

## Development

```bash
npm install
npm test
npm run lint
npm run format:check
npm run cover    # cover.png, 800 x 534, plain Node
npm run mutants  # mutation check of the guards (scripts/mutants.json), one at a time
```

## License

Apache-2.0 (see `LICENSE`). No third-party code: see `THIRD_PARTY_NOTICES.md`.

smart-me and its logo are trademarks of smart-me AG. This integration is unofficial and is not affiliated with, endorsed or sponsored by smart-me AG.
