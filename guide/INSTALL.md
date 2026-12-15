# Install

Rylow needs **Node.js 22.19 or newer**. Local verification has only been run on Node 24 on Windows 11. GitHub Actions run `49620184052` passed `npm ci`, build, pack, and `npx` smoke, but the Bun matrix failed while running the packed tarball; the workflow now installs it in an isolated Bun project and awaits a successful rerun (see `KNOWN_ISSUES.md`, KI-027).

## Run without installing

```bash
npx -y @rylow-ai/cli
bunx @rylow-ai/cli
```

## Install globally

```bash
npm install -g @rylow-ai/cli
rylow --version
```

The package is in alpha. Prereleases are published to the `next` dist-tag, so until `latest` is moved you may need `npm install -g @rylow-ai/cli@next`. Nothing from this repair has been published yet.

## Build from source

```bash
git clone https://github.com/shaik-raiyan/rylow.git
cd rylow
npm ci
npm run build
node packages/cli/dist/cli.mjs --version
```

## Check the install

```bash
rylow doctor
```

## Uninstall

```bash
rylow uninstall            # shows what is stored and the command that removes the binary
rylow uninstall --dry-run  # same, deletes nothing
rylow uninstall --purge    # also deletes saved credentials and sessions
```

`rylow uninstall` prints the exact `npm uninstall -g @rylow-ai/cli` style command for you to run; it does not remove the binary itself.
