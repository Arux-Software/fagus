# Fagus documentation

Fagus turns HTML and CSS into PDF the way Chrome prints them, without a browser. Its engine is
written in Rust; official packages bring it to PHP and Laravel (the Composer package
`nforst/fagus`) and to Node.js (the npm package `fagus`), with the same API. The engine also runs
as a command line tool, as a Rust crate and, experimentally, as a C library.

Start with [Getting started](getting-started.md); the other pages are references to look things
up in. The examples are given for PHP, for Laravel where it differs, and for Node.js: the
packages share their method names, and [node.md](node.md#differences-from-the-php-package) lists
where they differ.

```sh PHP
composer require nforst/fagus
```

```sh Node.js
npm install fagus
```

## Using Fagus

- [Getting started](getting-started.md): requirements, installing the Composer package or the
  npm package, the first PDF in PHP, in Laravel and in Node.js.
- [PHP API](php.md): the Composer package `nforst/fagus`: documents, the PDF they render to, the
  engine, diagnostics and exceptions.
- [Laravel](laravel.md): the same package in Laravel: the facade, Blade views, responses, disks,
  queues, Octane and the configuration.
- [Node.js API](node.md): the npm package `fagus`: documents, resolvers, HTTP responses, merging,
  signing, the engine and errors.
- [Resources](resources.md): where images, style sheets, fonts and frames come from, and what Fagus
  never loads.
- [Deployment](deployment.md): Docker, Alpine, servers without access to GitHub or npm, binaries
  of your own, Node.js, worker processes, speed and memory.
- [Troubleshooting](troubleshooting.md): error messages, diagnostics, differences from Chrome, and
  moving from Dompdf, mPDF, Browsershot, Snappy, Puppeteer or Playwright.
- [Coming from wkhtmltopdf](from-wkhtmltopdf.md): the flags of wkhtmltopdf and Snappy as CSS,
  headers and footers, page numbers and tables of contents.
- [Stability and upgrades](stability.md): what the public API is, what a release may change,
  deprecations and the supported versions of PHP, Laravel, Node.js and Rust.
- [Docs for AI assistants](ai-assistants.md): `llms.txt` and an MCP server for coding assistants.

## Writing documents

- [CSS reference](css.md): what Fagus supports, what it does differently from Chrome and what it
  does not support.
- [Paged media](paged-media.md): page sizes and margins, headers and footers, page numbers, page
  breaks, tables across pages, tables of contents, print shop marks.
- [Fonts](fonts.md): the built-in font, font directories, `@font-face`, system fonts, fallback,
  OpenType features and languages.
- [Extensions](extensions.md): what Fagus adds where CSS has no way, such as carry-over rows in
  tables that break across pages.

## The PDF

- [The PDF](pdf.md): metadata, links and the outline, tagged and accessible PDF (PDF/UA), PDF/A,
  attachments, electronic invoices (ZUGFeRD, Factur-X, XRechnung), reproducible output, merging
  finished PDFs into one.

## The engine on its own

- [Command line](cli.md): the `fagus` binary.
- [Rust library](rust.md): the engine as a Rust crate.
- [C library](ffi.md): the engine in your own process, through FFI (experimental).
- [Worker protocol](protocol.md): how the PHP and Node.js packages talk to the binary, and what a
  client for another language builds on.

## The project

- [Releasing](releasing.md): how a release reaches GitHub, Composer and npm.
- [Architecture decision records](adr/): why Fagus is built the way it is.
