# 10. Clients for other languages, with Node.js in this repository

- Status: accepted
- Date: 2026-12-14

## Context

[Issue #23](https://github.com/nforst/fagus/issues/23) asks how clients for other languages
(Node.js first, Go and Python later) should be organised: all in this repository and released
with the binary, in a repository per language, or as community packages outside it. It asks
whether such packages may carry "fagus" in their name, and whether the
[worker protocol](../protocol.md) or the [C library](../ffi.md) is the interface to build them
on. Its author wants Fagus from Node.js instead of Puppeteer, to drop Chrome from the deployment,
and offers to write the client.

What a client builds on is stable already. The binary, its commands and protocol 1 of the worker
are public API under [ADR 5](0005-public-api-and-deprecations.md): every binary of 1.x speaks
protocol 1, and a client written for 1.0 works with every one of them. The C library is not:
[ADR 8](0008-c-library-experimental.md) keeps it experimental, without callbacks, so that any
release may change it.

The PHP package is the model of a client. It starts `fagus worker`, checks `protocol` and
`version` in the worker's hello, sends requests in frames, answers the worker's questions for
resources, signatures, timestamps and revocation data, and replaces a worker that ended or grew.
It gets its binary from its Composer plugin, which downloads the binary of the package's release
from GitHub at install time and accepts it only with the SHA-256 that the package lists for that
release ([deployment.md](../deployment.md)). The package itself is the only place that can check
the file, since Composer knows nothing of it.

A Node.js package cannot ship the binary that way. npm 12 (July 2026) no longer runs the install
scripts of dependencies unless the project approves them (`npm approve-scripts`). A `postinstall`
that downloads the binary would then do nothing in every project and every CI build that has not
approved it, and the engine would find no binary at run time. The way that needs no script is a
package per platform: the main package lists them as `optionalDependencies`, each says with `os`,
`cpu` and `libc` where it runs, and npm installs only the one that fits. They are ordinary
packages from the registry, so the lockfile records each with its SHA-512 (`integrity`) and npm
checks every install against it.

Every client that is official is API for the rest of the major, with its own names, its own
tests and its share of every release. A client that is not official is its author's to shape and
to release when it suits the language.

## Decision

- **Node.js gets an official client**, in this repository under `node/`, released with the same
  version as the binary and the PHP package, from the same tag. A field added to the protocol
  comes to the worker, the PHP package and the Node.js client in the same change. The npm package
  is `fagus`.
- **TypeScript, ESM only, Node.js 22.12 or newer, no dependencies at run time.** The package
  ships JavaScript with its type declarations. Node.js 20 is out of maintenance since 2026-04-30;
  CommonJS code loads an ES module with `require()` from Node.js 22.12 on (22.12 with an
  `ExperimentalWarning`, from 22.13 on without), so `engines` asks for `^22.12.0 || >=24` and an
  ES module serves both kinds of code. Without dependencies,
  the package and its binary are all a project installs from Fagus. The minimum is raised in a
  minor release once Node.js no longer maintains the version, as PHP's is.
- **The binary comes from eight platform packages**, one for each binary of a release, named
  `@nforst/fagus-<platform>` under the npm user `nforst` (no organisation): `darwin-arm64`,
  `darwin-x64`, `linux-x64-gnu`, `linux-arm64-gnu`, `linux-x64-musl`, `linux-arm64-musl`,
  `win32-x64` and `freebsd-x64`. None has an install script. `fagus` lists each as an optional
  dependency with its exact version. Each holds exactly the bytes of the binary of the GitHub
  release, with `LICENSE-MIT`, `LICENSE-APACHE` and `THIRD-PARTY-NOTICES`. The engine takes its
  binary from the `binary` option, else from `FAGUS_BINARY`, else from the platform package,
  else from the `PATH`: the order of the PHP package, with the platform package where PHP has
  the binary its installer put into the package.
- **A workflow publishes them**, after the GitHub release is published: it checks the binaries
  against `SHA256SUMS` and their attestations, and the sums against those the PHP package pins
  for the release, so that npm gets the bytes Composer installs. It publishes the platform
  packages first and `fagus` last, through npm's trusted publishing, without a token, so every
  version carries provenance that names the workflow run and the commit it was built from: the
  workflow runs from the tag of the release, so that commit is the tagged one. A prerelease goes
  to the dist-tag `next`, a release to `latest`, and a patch release of an older minor version to
  `latest-<major>.<minor>`, so that it does not take `latest` from a newer one. The first release
  on npm is one after 1.4.1 (1.5.1, as the workflow of 1.5.0 failed to publish); 1.4.1 and older are not published there.
- **No check of the binary at run time.** The PHP package checks the SHA-256 because it
  downloads the file itself. With npm, the registry holds the platform package, the lockfile pins
  its SHA-512, npm checks it on every install, and the provenance says where it was built. A
  SHA-256 over the binary at every start of an engine would cost time and check nothing these do
  not.
- **The API mirrors the PHP API.** `Fagus`, `Document`, `Pdf`, `Engine`, `Merge`, `Sign` and
  `Signature` with the method names of the [PHP API](../php.md), so that its documentation
  carries over and someone who uses both learns one API. What renders, merges, signs or saves is
  asynchronous and returns a promise; resolvers and the callbacks of a signature may be
  asynchronous too. Data is `Uint8Array`, the enums of PHP are string literals (`'3b'`,
  `'en16931'`). Left out is what only PHP needs: `cache()` with a PSR-16 cache, `inline()` and
  `download()`, the Laravel integration and the installer. The client covers what protocol 1
  does: rendering, fonts, merging and signing. It is documented in `docs/node.md` and covered by
  ADR 5 like the PHP API.
- **The worker protocol is the interface for clients.** It is stable for 1.x, and it brings what
  ADR 8 lists for the worker: crash isolation, the sandbox, memory handed back, callbacks, and
  one binary for every client. The C library stays experimental; this record does not change
  ADR 8.
- **Clients for further languages are community packages for now**, released by their authors.
  Their names may contain "fagus" (`fagus-go`, `fagus-python`), if the package says that it is
  not official and ships `LICENSE-MIT`, `LICENSE-APACHE` and `THIRD-PARTY-NOTICES` with the binary
  it ships or downloads. Making another client official takes a record of its own.
- **What every client must do**, official or not, as the section
  [Versions](../protocol.md#versions) of the protocol says: stop with a clear message when
  `protocol` in the hello is not the one it speaks; compare `version` with the release it was
  written for and warn when they differ; and never hand out a PDF as encrypted, signed or with
  form fields when `encrypted`, `signed` or `forms` in `P` does not confirm it, since a worker of
  an older release ignores the fields it does not know.

## Consequences

Node.js projects get Fagus with `npm install fagus`, without a browser and without an install
script, on the platforms the binary is built for. The binary under Node.js and under PHP is the
same file of the same release.

There is a second API under the 1.x promise. Its names stay until 2.0, also those that turn out
badly; a prerelease on `next` gives time to hear about them first. Every new field of the
protocol needs both clients, with tests in both, before it is released.

A release has one more step: the workflow for npm, after the GitHub release. A version on npm
cannot in practice be taken back; its number is never free again, and a broken one is deprecated
and followed by a patch release. The release checks the platform packages before it publishes
them, and publishes `fagus` last, so that it never points at packages that are missing.

Left out for now: a pool of workers in one engine (`workers: n`), so one engine renders one
document after another and queues the rest; and an `npx fagus` command that runs the binary.
Both can be added in a minor release without breaking anything.

Community clients for Go, Python or other languages build on a documented, stable protocol and
the binaries of the releases, and the rules above tell their authors what they may call them and
what they must check.
