# Third-party notices

This integration is licensed under the Apache License 2.0 (see `LICENSE`).

It contains **no third-party code**. The calls, the authentication and the
meaning of the fields were read from the official OpenAPI description of the
smart-me API (`https://api.smart-me.com/swagger/v1/swagger.json`, "smart-me
API v1", read on 2026-12-04: 63 paths, none deprecated; security schemes
`OAuth2` and `Basic`), the interface of the service the integration talks to.
Nothing of it is copied into this repository: only the route `GET /Devices`,
HTTP Basic, and the names, units and meaning of the fields of the `Device`
schema are used, written anew in `src/smartme/`.

The structure of the integration, the index guard and the tests come from the
sibling integrations of the same author (`gladys-inexogy`,
`gladys-p1-monitor`), Apache-2.0.

Runtime dependency: `@gladysassistant/integration-sdk` (Apache-2.0), installed
by npm, not bundled here.

smart-me and its logo are trademarks of smart-me AG. This integration is unofficial and is not affiliated with, endorsed or sponsored by smart-me AG.
