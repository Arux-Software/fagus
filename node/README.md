# Fagus for Node.js

Fagus turns HTML and CSS into PDF the way Chrome prints them, without a browser. Modern CSS (flex,
grid, Tailwind), page breaks, headers and footers from `@page`, page numbers, PDF/A, accessible
PDF (PDF/UA), ZUGFeRD and Factur-X invoices, merging and digital signatures. The rendering happens
in a native engine written in Rust, which runs as a worker process and stays warm between
documents: a one-page invoice takes a few milliseconds.

```sh
npm install fagus
```

## Render a document

```js
import { Fagus } from 'fagus';

const html = `<!doctype html>
<html lang="en">
<head>
  <title>Invoice 2026-0042</title>
  <style>@page { size: A4; margin: 20mm 18mm; }</style>
</head>
<body>
  <img src="logo.png" alt="ACME">
  <h1>Invoice 2026-0042</h1>
</body>
</html>`;

const pdf = await Fagus.html(html)
  .baseDirectory('./resources/pdf')   // relative URLs, and the only files it may read
  .pdfA('3b')
  .save('invoice.pdf');

console.log(pdf.pages);                    // 1
console.log(pdf.diagnostics.map(String));  // CSS that was ignored, resources that are missing
```

The page size and margins come from `@page`, the PDF's title from `<title>` and its language from
`<html lang>`, as in a browser. Fagus does not go to the network and runs no scripts; images that
are not files come from a callback of yours (`resolver()`).

## Send it from a server

```js
import { createServer } from 'node:http';
import { Fagus, Pdf } from 'fagus';

createServer(async (request, response) => {
  const pdf = await Fagus.html(html).render();
  response.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': Pdf.contentDisposition('inline', 'invoice.pdf'),
  });
  response.end(pdf.bytes);
}).listen(3000);
```

Requests at the same time wait for their turn on the engine's worker; several engines render in
parallel.

## Merge and sign

```js
import { Fagus, Signature } from 'fagus';

const signature = Signature.fromPkcs12('./signing.p12', process.env.SIGNING_PASSWORD).reason('Invoice');

const invoice = await Fagus.html(html).pdfA('3b').render();
await Fagus.merge([invoice])
  .addFile('./terms.pdf')
  .save('invoice-with-terms.pdf');

await Fagus.signFile('./invoice-with-terms.pdf', signature).save('invoice-signed.pdf');
```

A key in a key management service or an HSM signs through a callback
(`Signature.withSigner()`); timestamps and validation data for long-term signatures come from
callbacks too.

## Requirements

- Node.js 22.12 or newer (Node.js 22 from 22.12 on, or 24 and later). The package is an ES
  module, which `require('fagus')` loads too, without a warning from Node.js 22.13 on.
- One of these platforms, for which npm installs the engine as an optional dependency,
  `@nforst/fagus-<platform>`, from the registry and without an install script:

  | System | Architectures |
  |---|---|
  | Linux with glibc (2.17 or newer) | x64, arm64 |
  | Linux with musl (Alpine) | x64, arm64 |
  | macOS | x64 (Intel), arm64 (Apple silicon) |
  | Windows | x64 |
  | FreeBSD | x64 |

Do not install with `--omit=optional`, which leaves the engine out, and install the dependencies
on the platform that runs the code: in a Docker image, run `npm ci` inside it instead of copying
`node_modules`. Elsewhere, set `FAGUS_BINARY` to a `fagus` binary of the same release. Every
platform prints the same PDF from the same input.

## Documentation

- [Node.js API](https://fagus.niklasforst.de/docs/node): every class, method and option.
- [Getting started](https://fagus.niklasforst.de/docs/getting-started), [CSS reference](https://fagus.niklasforst.de/docs/css),
  [Paged media](https://fagus.niklasforst.de/docs/paged-media), [Fonts](https://fagus.niklasforst.de/docs/fonts)
  and [The PDF](https://fagus.niklasforst.de/docs/pdf).
- [Deployment](https://fagus.niklasforst.de/docs/deployment#nodejs): Docker, Alpine, servers
  without access to the npm registry, serverless functions.

The npm package, the engine and the PHP package `nforst/fagus` are released together, with one
version number. Changes are listed in the
[changelog](https://github.com/nforst/fagus/blob/main/CHANGELOG.md).

## License

MIT or Apache-2.0, at your option. The engine includes third-party code under its own licenses,
listed in `THIRD-PARTY-NOTICES` of the platform package.
