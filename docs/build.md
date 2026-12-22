# Build the source edition

These instructions are for authorized builds under the [ownership notice](../LICENSE.txt). Install the released extension from the [Marketplace](installation.md).

Use Node.js 24.16 or later and pnpm 11.24.0. From a clean checkout run each command in order.

~~~sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm test
node --test apps/vscode/scripts/test-composer-*.mjs
node scripts/check-public-repository.mjs
~~~

To compile Alphanso alone after installation, run `pnpm --filter @moesis/alphanso run build`. It emits JavaScript and declarations in `packages/alphanso/dist`. The full build compiles the shared packages and the VS Code host, then copies the UI, brand assets, Three.js, D3 and notices. The extension entry point is `apps/vscode/out/extension.js`.

## Scope

This checkout is based on **26.1219.3**. It does not reproduce the [26.1222.2 Marketplace release](../CHANGELOG.md#2612222-december-22-2026-marketplace-only). For example, the source build still asks you to sign in and choose a Free project. See the [source edition guide](../apps/vscode/README.md#your-free-project) for that workflow.

For a later source update, look for `release-sync/current.json`. If present, it identifies the Marketplace package by version, byte count and SHA-256. It covers only the reviewed subset, not a byte-for-byte rebuild. The extension manifest can remain at the baseline version.

**Use an empty, isolated profile and a new workspace copy.** Do not open a store used by another build. This edition omits earlier migration support, the legacy continuation format, its CLI and the continuation controls. The diagnostic label differs, so historical results may be unavailable. The offline guide uses text instead of screenshots in three walkthrough steps.

No account servers, release jobs, deployment credentials or packaging tools are included. The checks exercise selected local behavior. They do not qualify a release or establish binary equivalence.
