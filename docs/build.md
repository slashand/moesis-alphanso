# Build the source edition

These instructions are for authorized builds under the [ownership notice](../LICENSE.txt). Install the released extension from the [Marketplace](installation.md).

Use Node.js 24.16 or later and pnpm 11.24.0. From a clean checkout run each command in order.

~~~sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm test
node scripts/check-public-repository.mjs
~~~

To compile Alphanso alone after installation, run `pnpm --filter @moesis/alphanso run build`. It emits JavaScript and declarations in `packages/alphanso/dist`. The full build compiles the shared packages and the VS Code host, then copies the UI, brand assets, Three.js, D3, sax and their notices. The extension entry point is `apps/vscode/out/extension.js`.

## Scope

This checkout is based on [26.1222.2](../CHANGELOG.md#2612222-december-22-2026). Free local work needs a trusted folder, not a Moesis account. Use your own agent or provider. See the [source edition guide](../apps/vscode/README.md#your-free-project).

The build compiles the mention parser before generating its browser script and combines Alphanso Visual with the picture inspector. The document readers require sax. The test command checks both composers, the generated browser scripts, the vendor notices and the offline client workflows. Use a clean checkout so old build output cannot mask a missing input.

**Use an empty, isolated profile and a new workspace copy.** Do not open a store used by another build. This edition omits earlier migration support, the legacy continuation format, its CLI and the continuation controls. The diagnostic label differs, so historical results may be unavailable. The offline guide uses text instead of screenshots in three walkthrough steps.

No account servers, release jobs, deployment credentials or packaging tools are included. The checks exercise selected local behavior. They do not qualify a release or establish binary equivalence.
