# Publishing the IDE Chat plugin

What is published, from where, and what only a person with the accounts can do. The plugin lives in this repository
(`plugins/buildin/integration/ide_chat`); no second repository is needed: both stores take the package, and the listing links back
here (`repository.directory`, issues, README).

| Target | Package | Id | Account needed |
|---|---|---|---|
| VS Code Marketplace | `dist/corvinos-chat-<v>.vsix` | `corvinos.corvinos-chat` | Publisher `corvinos` + Azure DevOps token |
| Open VSX (VSCodium, Cursor, Windsurf, Gitpod) | the same `.vsix` | `corvinos.corvinos-chat` | Eclipse account + Open VSX token |
| JetBrains Marketplace (PyCharm, IntelliJ, ...) | `dist/corvinos-chat-jetbrains-<v>.zip` | `com.corvinlabs.corvinos-chat` | Vendor profile on plugins.jetbrains.com |

## 1. Once: the VS Code publisher (about 15 minutes)

1. Sign in at <https://marketplace.visualstudio.com/manage> with a Microsoft account and **Create publisher**: id `corvinos`
   (the id in `vscode/package.json`; it cannot be changed later), display name "CorvinLabs". Use a company account, not a personal
   address: the publisher's contact data is shown publicly.
2. Create the token at <https://dev.azure.com> -> User settings -> Personal access tokens -> New token: **Organization: All
   accessible organizations**, **Scopes: Custom defined -> Marketplace -> Manage**, expiry as short as you can live with.
3. Optional, recommended: **Verify** the publisher domain (`corvin-labs.com`) in the publisher's page; it adds the verified badge.
4. Store the token as the repository secret `VSCE_PAT` (Settings -> Secrets and variables -> Actions) and create the environment
   `marketplace-publish` with yourself as required reviewer. The token is never typed into a chat or committed.

## 2. Every release

```sh
# 1. version: vscode/package.json (+ package-lock), package.json (+ package-lock), jetbrains plugin.xml, plugin.json, plugin.yaml, provider.py,
#    setup.py, CLIENT_VERSION in shared/client/corvin-client.mjs and CorvinClient.java, a '## <v>' heading in CHANGELOG.md and vscode/CHANGELOG.md,
#    the change notes in plugin.xml (all the same number; tests/release-version.test.mjs checks every one)
node scripts/build.mjs                       # shared view + client into both packages
npm install && npm test                      # live-console tests skip without a console; run them once by hand with one
(cd vscode && npm install --omit=dev && npx @vscode/vsce package --out ../dist/corvinos-chat-<v>.vsix)   # Node >= 20
(cd vscode && npx @vscode/vsce ls)           # the file list: no tests, no keys, no node_modules/.package-lock
(cd jetbrains && ./build.sh)                 # needs an installed IDE (IDE_HOME); copy build/dist/*.zip to dist/
java -jar verifier-cli-all.jar check-plugin dist/corvinos-chat-jetbrains-<v>.zip <IDE dir>      # must say "Compatible"
git tag ide-chat-v<v> && git push origin ide-chat-v<v>       # starts .github/workflows/publish-ide-chat.yml
```

The workflow repeats the tests, builds the `.vsix`, checks that the tag, `package.json` and the changelog agree, waits for your
approval (environment `marketplace-publish`) and then runs `vsce publish` (and `ovsx publish` when `OVSX_PAT` is set). By hand, with
the token in the environment: `VSCE_PAT=... npx @vscode/vsce publish --packagePath dist/corvinos-chat-<v>.vsix`.

The extension is published as a **preview** (`"preview": true`) while the version is 0.x. The first listing appears within minutes;
the Marketplace scans it for malware first.

## 3. Open VSX (optional, same package)

`npx ovsx create-namespace corvinos -p $OVSX_PAT` once, then `npx ovsx publish dist/corvinos-chat-<v>.vsix -p $OVSX_PAT`.
Sign the publisher agreement at <https://open-vsx.org> first.

## 4. JetBrains Marketplace

1. Create the vendor profile at <https://plugins.jetbrains.com> (company name `CorvinLabs`, public contact data).
2. **First upload by hand** (Upload plugin -> the ZIP): a new plugin goes through JetBrains' manual review, usually a few working
   days. The listing is built from `plugin.xml` (name, description, change notes, vendor) and `pluginIcon.svg`.
3. After the first approval, create a token (Profile -> Tokens) and upload updates with
   `curl -F pluginId=<numeric id> -F file=@dist/corvinos-chat-jetbrains-<v>.zip -H "Authorization: Bearer $TOKEN" https://plugins.jetbrains.com/plugin/uploadPlugin`.
4. `since-build 263` means 2026.3 and newer; raise or lower it only with a Plugin Verifier run against that IDE.

## 5. What the reviewers look for

- Install flow: the extension installs nothing by itself. CorvinOS and Claude Code are installed after a modal confirmation that names
  the exact command, in a visible terminal. This is the only way both stores allow a plugin to bring software along.
- Network: only `127.0.0.1` (the local console). No telemetry. Documented in the README under Privacy.
- Data it reads: selection, file names of open editors (switchable), the microphone while recording, one boolean from
  `claude auth status`.
- Icons: the official CorvinOS mark (`assets/brand` in CorvinOS), 128 px PNG for VS Code, SVG for JetBrains.
- License: Apache-2.0 (`LICENSE` is in the package).

## 6. Rolling back

`npx @vscode/vsce unpublish corvinos.corvinos-chat` removes the listing (and its install count). To withdraw one version,
publish a higher one; the Marketplace never serves a lower version than the newest.
