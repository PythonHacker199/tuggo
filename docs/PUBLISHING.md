# Publishing Tuggo to the VS Code Marketplace

Everything is prepared in the code. Only you can do the steps below, because they need
your Microsoft account and an access token. **Never paste the token into a chat, a file
or a commit** – type it only into the `vsce login` prompt.

The extension is published as **`tuggo.tuggo-vscode`** (publisher `tuggo`, display name "Tuggo",
marked *Preview*). It is free and has no telemetry.

## One-time setup (about 10 minutes)

1. **Create the publisher**
   - Open <https://marketplace.visualstudio.com/manage> and sign in with a Microsoft account.
   - Click **Create publisher**. Use **ID: `tuggo`** and **Name: `Tuggo`**.
   - If the ID `tuggo` is already taken, pick another (for example `tuggo-app`) and change
     `"publisher"` in [`packages/vscode/package.json`](../packages/vscode/package.json) to match.

2. **Create a Personal Access Token (PAT)**
   - Open <https://dev.azure.com>, sign in with the **same** Microsoft account
     (create a free organization if it asks).
   - Top right: **User settings → Personal access tokens → New Token**.
   - Name: `vsce`. Organization: **All accessible organizations**. Expiration: your choice.
   - Scopes: **Custom defined → Show all scopes → Marketplace → Manage**.
   - Click **Create** and copy the token. You will only see it once.

3. **Log in once from a terminal** in the project folder:

   ```powershell
   cd packages/vscode
   npx vsce login tuggo
   ```

   Paste the token when it asks. `vsce` stores it in your system's credential store,
   not in the project.

## Every release

1. Bump `"version"` in `packages/vscode/package.json` (for example `0.4.0` → `0.4.1`).
2. From the project root:

   ```powershell
   npm run check
   npm run test:vscode
   npm run publish -w tuggo-vscode
   ```

   `publish` builds a production bundle, packages `dist/tuggo-vscode.vsix` and uploads it.
3. The Marketplace verifies the upload (usually a few minutes). Then it is live at
   <https://marketplace.visualstudio.com/items?itemName=tuggo.tuggo-vscode>.

## Without a token: upload in the browser

This is how 0.4.1 was published (9 Dec 2026). Signing in to Azure DevOps with a personal
(Outlook/Gmail) Microsoft account can fail with *AADSTS50020 … does not exist in tenant*; the
Marketplace's own page doesn't need Azure DevOps at all.

1. Build the package from the project root: `npm run check`, `npm run test:vscode`, then `npm run package:vscode`.
2. In a private browser window, open <https://marketplace.visualstudio.com/manage/publishers/tuggo>
   and sign in with the publisher's Microsoft account.
3. First release: **+ New extension → Visual Studio Code**. Later releases: on the Tuggo row, **⋯ → Update**.
4. Upload `packages/vscode/dist/tuggo-vscode.vsix`. Verification usually takes a few minutes.
5. Check it: `npx vsce show tuggo.tuggo-vscode` (from `packages/vscode`) shows the new version.

## The CLI on npm (`@tuggo/cli`)

npm refused the plain name `tuggo` as "too similar to existing package turbo", so the CLI is
published under the `tuggo` npm organisation as `@tuggo/cli`. The command is still `tuggo`.
The package is one bundled file (`dist/bin.js`, built by `packages/cli/scripts/build.ts`) with
`@tuggo/core` inside, so it has no dependencies.

Every release:

1. Bump `"version"` in `packages/cli/package.json`.
2. From the project root: `npm run check`, then try the package: `npm run pack:cli` creates
   `packages/cli/tuggo-cli-<version>.tgz`; install it with `npm install -g <that file>` and run `tuggo doctor`.
3. Publish (npm requires two-factor authentication for publishing):

   ```powershell
   npm.cmd publish -w @tuggo/cli --auth-type=legacy
   ```

   Enter the one-time code from your authenticator app when asked. Use `npm.cmd` in PowerShell if
   scripts are blocked. If the browser approval flow fails with `404 … /-/v1/done`, it expired:
   run the command again and approve faster, or use `--auth-type=legacy` as above.
4. Check it: `npm view @tuggo/cli version`.

## Notes

- **The GitHub repository is private**, so the manifest has no `repository` field and the
  package step passes `--allow-missing-repository`. If you make the repo public later, add
  `"repository": {"type": "git", "url": "https://github.com/PythonHacker199/tuggo.git"}` back.
- **Old PushPilot extension:** the extension you installed earlier (`pushpilot.pushpilot-vscode`)
  is a different ID. Uninstall it once Tuggo is installed:
  `code --uninstall-extension pushpilot.pushpilot-vscode` (use the VS Code `code`, not Cursor's).
- **If Microsoft stops accepting PATs** for the Marketplace, sign in with the Azure CLI
  (`az login`) and run `npx vsce publish --azure-credential --packagePath dist/tuggo-vscode.vsix`
  from `packages/vscode` instead.
- To try a build without publishing: `npm run package:vscode`, then install
  `packages/vscode/dist/tuggo-vscode.vsix` with **Extensions → … → Install from VSIX**.
