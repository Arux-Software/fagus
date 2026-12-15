# Getting started

Fagus turns HTML and CSS into PDF the way Chrome prints them. Its engine is a native binary
written in Rust, and two official packages bring it to your code: the Composer package
`nforst/fagus` for PHP, which integrates with Laravel too, and the npm package `fagus` for
Node.js. Both have the same API and run the same binary. There is no browser or Docker image to
install.

## Requirements

- PHP 8.3 or newer, with `proc_open()` allowed (it is unless `disable_functions` lists it), or
  Node.js 22.12 or newer (Node.js 22 from 22.12 on, or 24 and later).
- For the Laravel integration: Laravel 13. Older versions of Laravel conflict with the package.
- One of these platforms, for either package:

  | System | Architectures |
  |---|---|
  | Linux with glibc (2.17 or newer) | x64, arm64 |
  | Linux with musl (Alpine) | x64, arm64 |
  | macOS | x64 (Intel), arm64 (Apple silicon) |
  | Windows | x64 |
  | FreeBSD (14 or newer, tested on 14 and 15) | x64 |

Every platform prints the same PDF from the same input. PHP needs no Node.js, and Node.js no PHP.

## Install the package

```sh PHP
composer require nforst/fagus
```

```sh Node.js
npm install fagus
```

The package brings the engine's binary in its own way, described below for each. Laravel
discovers the Composer package on its own.

### With Composer

The package contains a Composer plugin. Composer asks once whether you trust it:

```text
Do you trust "nforst/fagus" to execute code and wish to enable it now? (writes "allow-plugins" to composer.json) [y,n,d,?]
```

Answer `y`. Composer then writes this to your `composer.json`, which you commit:

```json
"config": {
    "allow-plugins": {
        "nforst/fagus": true
    }
}
```

After every `composer install` and `composer update`, the plugin installs the `fagus` binary of
the package's release for the platform Composer runs on:

1. It works out the target, such as `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-musl` or
   `aarch64-apple-darwin`.
2. It downloads `fagus-<target>` from the GitHub release of the package's version, or takes it
   from Composer's cache if it was downloaded before.
3. It checks the file's SHA-256 against the sum the package lists for that release
   (`php/fagus/src/Internal/Release.php`). A file with another sum is not installed.
4. It writes the binary into the package (`vendor/nforst/fagus/php/fagus/bin/fagus`), where the
   engine looks for it.

If the binary cannot be installed, Composer does not fail: it prints a warning that starts with
`fagus:` and goes on. Run `vendor/bin/fagus-install` (in Laravel: `php artisan fagus:install`)
to try again; [troubleshooting.md](troubleshooting.md) lists the messages. With
`FAGUS_INSTALL_STRICT=1`, Composer fails instead
([deployment.md](deployment.md#fail-the-build-without-the-binary)). Servers without access
to GitHub, Docker builds and binaries of your own are covered in [deployment.md](deployment.md).

### With npm

The binary comes from the registry as an optional dependency of `fagus`: one package per
platform, such as `@nforst/fagus-linux-x64-gnu`, of which npm installs the one that matches the
machine's operating system, processor and C library. There is no install script and no download
from GitHub; the lockfile records each package with its checksum, and npm checks it on every
install. pnpm, Yarn and Bun install it the same way.

Do not install with `--omit=optional`, which leaves the binary out, and install the dependencies
where the code runs: a `node_modules` from a Mac has no binary for a Linux container
([deployment.md](deployment.md#nodejs)). The package is an ES module with its TypeScript
declarations; CommonJS code loads it with `require()` ([node.md](node.md#load-it-from-commonjs)).

## Your first PDF

Save this as `invoice.php` or `invoice.mjs`:

```php PHP
<?php

require 'vendor/autoload.php';

use Fagus\Fagus;

$html = <<<'HTML'
<!doctype html>
<html lang="en">
<head>
  <title>Invoice 2026-0042</title>
  <style>
    @page {
      size: A4;
      margin: 20mm 18mm;
      @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 9pt; }
    }
    body { font-family: sans-serif; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border-bottom: 1px solid #ddd; padding: 4px; text-align: left; }
  </style>
</head>
<body>
  <h1>Invoice 2026-0042</h1>
  <table>
    <thead><tr><th>Item</th><th>Amount</th></tr></thead>
    <tbody><tr><td>Consulting</td><td>1,200.00 EUR</td></tr></tbody>
  </table>
</body>
</html>
HTML;

$pdf = Fagus::html($html)->save('invoice.pdf');

echo $pdf->pages();          // 1
print_r($pdf->diagnostics()); // CSS that was ignored, resources that are missing
```

```js Node.js
import { Fagus } from 'fagus';

const html = `<!doctype html>
<html lang="en">
<head>
  <title>Invoice 2026-0042</title>
  <style>
    @page {
      size: A4;
      margin: 20mm 18mm;
      @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 9pt; }
    }
    body { font-family: sans-serif; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border-bottom: 1px solid #ddd; padding: 4px; text-align: left; }
  </style>
</head>
<body>
  <h1>Invoice 2026-0042</h1>
  <table>
    <thead><tr><th>Item</th><th>Amount</th></tr></thead>
    <tbody><tr><td>Consulting</td><td>1,200.00 EUR</td></tr></tbody>
  </table>
</body>
</html>`;

const pdf = await Fagus.html(html).save('invoice.pdf');

console.log(pdf.pages);                    // 1
console.log(pdf.diagnostics.map(String));  // CSS that was ignored, resources that are missing
```

and run it with `php invoice.php` or `node invoice.mjs`. The methods have the same names in both
packages; in Node.js, what renders or saves returns a promise, and the page count and diagnostics
are properties.

The document describes itself, as in a browser: the page size and margins come from `@page`, the
PDF's title from `<title>` and its language from `<html lang>`. Without an `@page` rule, pages are
A4 (Chrome uses the paper size of its printer settings, often Letter).

Text is set in Inter, the font built into Fagus, until you add fonts of your own. Fagus has no
serif font: text without a `font-family`, which a browser sets in Times, comes out in Inter too,
and in the first font of your font directories once there are any. Put font files into a font
directory and name the family in your CSS, or say which families `serif`, `sans-serif` and
`monospace` stand for ([fonts.md](fonts.md#set-the-generic-families)).

The first document starts the engine's worker process, which takes a few milliseconds; the
following documents of the same PHP or Node.js process render on the running worker. A Node.js
script ends when its work is done: an idle worker does not keep it running.

### Images, stylesheets and fonts from files

Fagus reads no files unless you name a directory. Relative URLs resolve against the base
directory, and only files inside it are read:

```php PHP
$pdf = Fagus::html($html)
    ->baseDirectory(__DIR__.'/resources/pdf')   // <img src="logo.png">, <link href="invoice.css">
    ->render();
```

```js Node.js
const pdf = await Fagus.html(html)
  .baseDirectory('./resources/pdf')   // <img src="logo.png">, <link href="invoice.css">
  .render();
```

In Node.js a relative directory is taken from the working directory of the process; for one next to
the module, start from `import.meta.dirname`. URLs with `http:` or `https:` are never fetched.
[resources.md](resources.md) describes where resources come from and how to hand them over.

## Your first PDF in Laravel

Laravel 13 discovers the package on its own: the `Fagus` facade, Blade views, responses and
filesystem disks work after `composer require`. Write the document as a Blade view, for example
`resources/views/invoices/show.blade.php`:

```blade
<!doctype html>
<html lang="en">
<head>
  <title>Invoice {{ $invoice->number }}</title>
  <style>
    @page { size: A4; margin: 20mm 18mm; }
    body { font-family: sans-serif; }
  </style>
</head>
<body>
  <img src="/images/logo.png" alt="ACME">
  <h1>Invoice {{ $invoice->number }}</h1>
</body>
</html>
```

and return it from a controller:

```php
use App\Models\Invoice;
use Fagus\Laravel\Facades\Fagus;

class InvoicePdfController
{
    public function __invoke(Invoice $invoice)
    {
        return Fagus::view('invoices.show', ['invoice' => $invoice])
            ->name("invoice-{$invoice->number}.pdf");   // shown in the browser
    }
}
```

The browser shows the PDF. `->download()` sends it as a download, and `->store()` writes it to a
filesystem disk:

```php
Fagus::view('invoices.show', ['invoice' => $invoice])->download('invoice.pdf');
Fagus::view('invoices.show', ['invoice' => $invoice])->store('invoices/2026-0042.pdf', 's3');
```

In Laravel, relative URLs resolve against `public/`, so `/images/logo.png` is
`public/images/logo.png`. Publish the configuration to change this and the fonts:

```sh
php artisan vendor:publish --tag=fagus-config
```

Use the facade `Fagus\Laravel\Facades\Fagus` in Laravel, not the class `Fagus\Fagus`: the facade
renders with the engine and the settings of `config/fagus.php`.

## Send the PDF from a Node.js server

The Node.js package has no `inline()` or `download()`, as Node.js has no one way to answer a
request. Send `pdf.bytes` with the header that `Pdf.contentDisposition()` makes:

```js
import { createServer } from 'node:http';
import { Fagus, Pdf } from 'fagus';

createServer(async (request, response) => {
  const pdf = await Fagus.html(html).render();
  response.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': Pdf.contentDisposition('inline', 'invoice.pdf'),   // or 'attachment'
  });
  response.end(pdf.bytes);
}).listen(3000);
```

[node.md](node.md#send-the-pdf-over-http) shows the same with Express and Fastify, and how to
handle errors.

## Where to go next

- [php.md](php.md): every method of the PHP API.
- [laravel.md](laravel.md): views, responses, disks, queues, Octane and the configuration.
- [node.md](node.md): every method of the Node.js API: resolvers, HTTP responses, merging,
  signing and the engine.
- [resources.md](resources.md): images, stylesheets, fonts and frames, and what Fagus never reads.
- [paged-media.md](paged-media.md): page sizes, margins, headers, footers and page numbers.
- [css.md](css.md): the CSS that Fagus renders.
- [fonts.md](fonts.md): web fonts, font directories and system fonts.
- [pdf.md](pdf.md): PDF/A, PDF/UA, attachments and ZUGFeRD/Factur-X invoices.
- [deployment.md](deployment.md): Docker, Alpine, servers without access to GitHub or npm, and
  worker processes.
- [troubleshooting.md](troubleshooting.md): error messages, diagnostics and differences from Chrome.
