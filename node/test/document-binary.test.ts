import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { Document } from '../src/document.ts';
import { Engine } from '../src/engine.ts';
import { RenderError } from '../src/errors.ts';
import { Fagus } from '../src/fagus.ts';
import { LayoutBox, LayoutPage } from '../src/layout.ts';

// The real binary, built from this repository (`cargo build --release`) or of the package's
// release. Without one these tests are skipped; the stand-in of `document.test.ts` covers the
// protocol.
const binary = process.env['FAGUS_BINARY'];
const skip = binary === undefined || binary === '' ? 'FAGUS_BINARY is not set to a fagus binary.' : false;

const repository = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const fonts = repository('tests/fonts');

/** The bytes of a PDF as Latin-1 text, so that a byte is a character. */
function text(pdf: Uint8Array): string {
  return Buffer.from(pdf).toString('latin1');
}

/**
 * The bytes of a PDF followed by the decoded contents of its object streams, where the
 * dictionaries of the document are.
 */
function decoded(pdf: Uint8Array): string {
  const bytes = Buffer.from(pdf);
  let decoded = bytes.toString('latin1');
  for (const match of decoded.matchAll(/\/Type\/ObjStm\/N \d+\/First \d+\/Filter\/FlateDecode\/Length (\d+)>>\nstream\n/g)) {
    const start = match.index + match[0].length;
    decoded += inflateSync(bytes.subarray(start, start + Number(match[1]))).toString('latin1');
  }

  return decoded;
}

/** The error a promise rejects with. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => assert.fail('It did not fail.'), (error: unknown) => error);
}

describe('documents rendered by the binary', { skip }, () => {
  const engine = new Engine({ fontDirectories: [fonts], onWarning: () => {} });
  const created = new Date('2026-11-02T12:00:00Z');
  after(() => engine.close());

  it('renders HTML to PDF', async () => {
    const pdf = await Document.html('<style>body { font-family: Inter }</style><h1>Rechnung</h1><p>Hallo</p>').render(engine);

    assert.equal(text(pdf.bytes).slice(0, 5), '%PDF-');
    assert.equal(pdf.pages, 1);
    assert.deepEqual(pdf.diagnostics, []);
    assert.ok('layout' in pdf.timings);
    assert.equal((await engine.render(Document.html('<p style="break-after: page">Eins</p><p>Zwei</p>'))).pages, 2);
  });

  it('renders XHTML', async () => {
    // An empty-element tag closes the `div` in XHTML only; in HTML it holds the paragraph.
    const markup = '<html xmlns="http://www.w3.org/1999/xhtml"><body><div style="break-after: page"/><p>Zwei</p></body></html>';

    assert.equal((await Document.xhtml(markup).render(engine)).pages, 2);
    assert.equal((await Document.html(markup).render(engine)).pages, 1);
  });

  it('adds style sheets after those of the document', async () => {
    const pdf = await Document.html('<p>Eins</p><p>Zwei</p><p>Drei</p>')
      .stylesheet('p + p { break-before: page }')
      .stylesheet(Buffer.from('p { colr: red }'), 'pdf.css')
      .render(engine);

    assert.equal(pdf.pages, 3);
    assert.deepEqual(pdf.diagnostics.map((diagnostic) => [diagnostic.source, diagnostic.code]), [['pdf.css', 'css.unknown-property']]);
  });

  it('uses resources that are handed over', async () => {
    const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const pdf = await Document.html('<img src="logo.png" width="20" height="20">').resource('logo.png', pixel).render(engine);

    assert.deepEqual(pdf.diagnostics, []);
    assert.match(text(pdf.bytes), /\/Subtype\s*\/Image/);
  });

  it('reads files from the base directory, and none without one', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'fagus base '));
    try {
      copyFileSync(repository('tests/corpus/images/logo.png'), join(directory, 'logo.png'));
      const document = Document.html('<img src="logo.png" width="40">');

      const pdf = await document.baseDirectory(directory).render(engine);
      assert.deepEqual(pdf.diagnostics, []);
      assert.match(text(pdf.bytes), /\/Subtype\s*\/Image/);

      const without = await document.render(engine);
      assert.deepEqual(without.diagnostics.map((diagnostic) => diagnostic.code), ['resource.not-loaded']);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('asks the resolver for resources', async () => {
    const font = readFileSync(join(fonts, 'Inter-Bold.ttf'));
    const asked: string[] = [];
    const pdf = await Document.html('<style>@font-face { font-family: Hausschrift; src: url(fonts/haus.ttf) } p { font-family: Hausschrift }</style><p>Hallo</p>')
      .resolver(async (url) => {
        asked.push(url);
        await new Promise((resolve) => setTimeout(resolve, 1));

        return url === 'fonts/haus.ttf' ? font : null;
      })
      .render(engine);

    assert.deepEqual(asked, ['fonts/haus.ttf']);
    assert.deepEqual(pdf.diagnostics, []);
  });

  it('asks a resolver for many resources at once, and one for one URL gives the same PDF', async () => {
    const html = '<link rel=stylesheet href=a.css><link rel=stylesheet href=b.css><link rel=stylesheet href=handed.css>'
      + '<img src=1.svg><img src=2.svg><img src=1.svg><img src=missing.svg><p>x</p>';
    const files = new Map([
      ['a.css', 'p { aus-a: 1; background: url(3.svg) }'],
      ['b.css', 'p { aus-b: 1 }'],
      ['1.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>'],
      ['2.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="blue"/></svg>'],
      ['3.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="lime"/></svg>'],
    ]);
    const document = Document.html(html).resource('handed.css', 'p { color: black }').created(created);

    // The style sheets together, then the images, each URL once; what was handed over is not
    // asked for.
    const batches: string[][] = [];
    const many = await document.resolveMany(async (urls) => {
      batches.push(urls);

      return new Map(urls.filter((url) => files.has(url)).map((url) => [url, files.get(url)]));
    }).render(engine);
    assert.deepEqual(batches, [['a.css', 'b.css'], ['1.svg', '2.svg', 'missing.svg', '3.svg']]);

    // A resolver for one URL is called for the same URLs in the same order, all of a batch at
    // once, and the PDF is the same.
    const asked: string[] = [];
    let running = 0;
    let overlapped = 0;
    const single = await document.resolver(async (url) => {
      asked.push(url);
      overlapped = Math.max(overlapped, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;

      return files.get(url);
    }).render(engine);
    assert.deepEqual(asked, batches.flat());
    assert.equal(overlapped, 4, 'the four images of the second batch at once');
    assert.deepEqual(single.bytes, many.bytes);
    assert.deepEqual(single.diagnostics.map(String), many.diagnostics.map(String));
    const messages = many.diagnostics.map(String).join('\n');
    assert.match(messages, /aus-a/);
    assert.match(messages, /aus-b/);
    assert.match(messages, /image `missing.svg` could not be loaded/);
  });

  it('fails with what a resolver throws, and a new worker takes over', async () => {
    const reason = new Error('Kein Zugriff');
    const error = await failure(Document.html('<img src="bild.png">').resolveMany(() => {
      throw reason;
    }).render(engine));

    assert.equal(error, reason);
    assert.equal((await Document.html('<p>Weiter</p>').render(engine)).pages, 1);
  });

  it('writes PDF/A', async () => {
    const pdf = await Document.html('<p>Archiv</p>').pdfA().render(engine);
    assert.ok(text(pdf.bytes).includes('<pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>'));

    const old = await Document.html('<p>Archiv</p>').pdfA('1b').render(engine);
    assert.equal(text(old.bytes).slice(0, 8), '%PDF-1.4');

    const error = await failure(Document.html('<p style="opacity: 0.5">Archiv</p>').pdfA('1b').render(engine));
    assert.ok(error instanceof RenderError, String(error));
    assert.match(error.message, /PDF\/A-1 forbids transparency/);
  });

  it('writes tagged and accessible PDF, and says why a document is not', async () => {
    const html = '<!doctype html><html lang="de"><title>Rechnung</title><h1>Rechnung</h1><p>Danke.</p>';
    assert.ok(decoded((await Document.html(html).render(engine)).bytes).includes('/StructTreeRoot'), 'tagged by default');
    assert.ok(!decoded((await Document.html(html).tagged(false).render(engine)).bytes).includes('/StructTreeRoot'));

    const pdf = await Document.html(html).accessible().pdfA('3a').render(engine);
    assert.ok(text(pdf.bytes).includes('<pdfuaid:part>1</pdfuaid:part>'));
    assert.ok(text(pdf.bytes).includes('<pdfaid:conformance>A</pdfaid:conformance>'));

    // The diagnostics found before rendering failed come with the error.
    const error = await failure(Document.html('<style>p { colr: red }</style><p>Brief</p>').accessible().render(engine));
    assert.ok(error instanceof RenderError, String(error));
    assert.match(error.message, /PDF\/UA-1/);
    assert.deepEqual(error.diagnostics.map((diagnostic) => diagnostic.code), ['css.unknown-property']);
  });

  it('makes form fields', async () => {
    const html = '<!doctype html><p><input name="name" value="Ada"> <input type="checkbox" name="ok" checked>';
    assert.ok(!decoded((await Document.html(html).render(engine)).bytes).includes('/AcroForm'), 'off by default');

    const pdf = decoded((await Document.html(html).forms().render(engine)).bytes);
    assert.ok(pdf.includes('/AcroForm'));
    assert.ok(pdf.includes('/T (name)'));
    assert.ok(pdf.includes('/V (Ada)'));
  });

  it('attaches files, described by their names unless described', async () => {
    // Bytes that text mode would change on Windows, and many that do not compress.
    const data = Buffer.concat([Buffer.from('\r\n\n\r\x1a\x00', 'latin1'), randomBytes(1 << 16), Buffer.from('\r\n')]);
    const pdf = await Document.html('<!doctype html><html lang="de"><title>Anhang</title><p>Anhang</p>')
      .attach('notiz.txt', 'Danke!', { mime: 'text/plain', relationship: 'supplement', description: 'Eine Notiz' })
      .attach('daten.csv', 'a;b\n', { mime: 'text/csv', relationship: 'data' })
      .attach('daten.bin', data)
      .pdfA('3b')
      .render(engine);
    const content = decoded(pdf.bytes);

    assert.ok(content.includes('/F(notiz.txt)'));
    assert.ok(content.includes('/Desc(Eine Notiz)'));
    assert.ok(content.includes('/Desc(daten.csv)'));
    assert.ok(text(pdf.bytes).includes(data.toString('latin1')), 'the bytes unchanged');
  });

  it('writes Factur-X invoices', async () => {
    const xml = readFileSync(repository('tests/corpus/invoice/factur-x.xml'));
    const pdf = await Document.html('<p>Rechnung</p>')
      .facturX(xml)
      .created(new Date('2026-11-02T13:00:00+01:00'))
      .render(engine);
    const bytes = text(pdf.bytes);

    assert.ok(decoded(pdf.bytes).includes('/F(factur-x.xml)'));
    assert.ok(bytes.includes('<pdfaid:part>3</pdfaid:part>'));
    assert.ok(bytes.includes('<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>'));
    assert.ok(bytes.includes('2026-11-02T12:00:00'), 'the date in UTC');

    const xrechnung = text((await Document.html('<p>Rechnung</p>')
      .facturX(xml, { profile: 'xrechnung', version: '3.0', description: 'XRechnung Invoice' })
      .render(engine)).bytes);
    assert.ok(xrechnung.includes('<fx:Version>3.0</fx:Version>'));
    assert.ok(xrechnung.includes('<fx:ConformanceLevel>XRECHNUNG</fx:ConformanceLevel>'));
  });

  it('encrypts PDFs, as the binary confirms', async () => {
    const html = '<title>Gehalt</title><p>Gehaltsabrechnung</p>';
    const pdf = await Document.html(html).encrypt({ userPassword: 'user', ownerPassword: 'owner', permissions: ['print', 'copy'] }).render(engine);

    assert.equal(pdf.pages, 1);
    assert.match(text(pdf.bytes), /\/Filter\/Standard\/V 5\/R 6\/.*\/P -1324\//);
    assert.ok(!text(pdf.bytes).includes('Gehalt'), 'the metadata is encrypted too');
    assert.match(text((await Document.html(html).encrypt({ ownerPassword: 'owner', permissions: [] }).render(engine)).bytes), /\/P -3392\//);

    const error = await failure(Document.html(html).pdfA().encrypt({ userPassword: 'user' }).render(engine));
    assert.ok(error instanceof RenderError, String(error));
    assert.match(error.message, /PDF\/A forbids encryption/);
  });

  it('chooses how the PDF opens', async () => {
    const document = Document.html('<title>Handbuch</title><h1>Eins</h1><h1 style="break-before: page">Zwei</h1>').created(created);
    const pdf = await document.initialView({ pageMode: 'outlines', pageLayout: 'two-column-right', zoom: 'fit-width', page: 2, fitWindow: true }).render(engine);
    const content = decoded(pdf.bytes);

    assert.deepEqual(pdf.diagnostics, []);
    assert.ok(content.includes('/ViewerPreferences<</DisplayDocTitle true/FitWindow true>>'));
    assert.ok(content.includes('/PageMode/UseOutlines'));
    assert.ok(content.includes('/PageLayout/TwoColumnRight'));
    assert.match(content, /\/OpenAction\[\d+ 0 R\/FitH 841\.92\]/);
    assert.ok(decoded((await document.initialView({ zoom: 150 }).render(engine)).bytes).includes('/XYZ null 841.92 1.5]'));
    assert.deepEqual((await document.initialView().render(engine)).bytes, (await document.render(engine)).bytes);

    const missing = await document.initialView({ page: 3 }).render(engine);
    assert.deepEqual(missing.diagnostics.map((diagnostic) => diagnostic.code), ['pdf.view-ignored']);
  });

  it('writes the same bytes for a fixed date of creation', async () => {
    const document = Document.html('<h1>Gleich</h1><p>Zweimal</p>').created(created);
    const [first, second] = [await document.render(engine), await document.render(engine)];

    assert.deepEqual(first.bytes, second.bytes);
    assert.ok(text(first.bytes).includes('2026-11-02T12:00:00'));
  });

  it('reports where elements ended up when asked', async () => {
    const rows = Array.from({ length: 20 }, (_, row) => `<tr><td>Row ${row}</td></tr>`).join('');
    const document = Document.html(
      `<!DOCTYPE html><style>@page { size: 400px 300px; margin: 20px } body { margin: 0; font: 14px/20px Inter }
       h1 { margin: 0; height: 50px; font-size: 14px } table { border-spacing: 0 } td, th { padding: 0 }</style>
       <h1 id="title">Invoice</h1><table id="items"><thead><tr><th>Item</th></tr></thead><tbody>${rows}</tbody></table>
       <p id="total" style="margin: 0">Total</p><span id="hidden" style="display: none"></span>`,
    );

    const plain = await document.render(engine);
    assert.throws(() => plain.layout(), /^FagusError: The layout was not reported/);

    const layout = (await document.reportLayout().render(engine)).layout();
    assert.equal(layout.pages.length, 2);
    assert.deepEqual(layout.page(2), new LayoutPage(2, 300, 225));
    assert.deepEqual(layout.elements.map((element) => element.id), ['title', 'items', 'total', 'hidden']);
    const title = layout.element('title');
    assert.deepEqual(title?.boxes, [new LayoutBox(1, 15, 15, title?.boxes[0]?.width ?? 0, 37.5)]);
    // The page area is 195pt tall: the title, the header and nine rows fit on the first page.
    const items = layout.element('items');
    assert.equal(items?.tag, 'table');
    assert.deepEqual(items.pages(), [1, 2]);
    assert.equal(items.rows[0]?.section, 'header');
    assert.deepEqual(items.rows[0]?.pages(), [1, 2]);
    assert.deepEqual([items.rows[9]?.pages(), items.rows[10]?.pages()], [[1], [2]]);
    assert.equal(items.rows[10]?.index, 9);
    assert.equal(items.rowsOnPage(1).length, 10);
    const total = layout.element('total');
    assert.equal(total?.lastPage(), 2);
    assert.equal(total.boxes[0]?.y, 195);
    assert.equal(total.boxes[0]?.bottom(), 210);
    assert.deepEqual(layout.element('hidden')?.boxes, []);
    assert.equal(layout.element('hidden')?.firstPage(), undefined);
    assert.equal(layout.element('missing'), undefined);
  });

  it('fails in strict mode with the diagnostics', async () => {
    const document = Document.html('<style>p { colr: red }</style><img src="fehlt.png"><p>x</p>');
    assert.equal((await document.render(engine)).diagnostics.length, 2);

    const error = await failure(document.strict().render(engine));
    assert.ok(error instanceof RenderError, String(error));
    assert.match(error.message, /^2 diagnostics in strict mode:\n/);
    assert.equal(error.diagnostics.length, 2);
  });

  it('renders documents given at once one after the other', async () => {
    const pdfs = await Promise.all([1, 2, 3, 4, 5].map((pages) => Document.html('<p style="break-after: page">x</p>'.repeat(pages))
      .resolver(async () => null)
      .render(engine)));

    assert.deepEqual(pdfs.map((pdf) => pdf.pages), [1, 2, 3, 4, 5]);
  });

  it('cancels a render, and the next one starts a new worker', async () => {
    const reason = new Error('cancelled');
    const long = Document.html('<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>'.repeat(50_000));
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(reason), 100);

    assert.equal(await failure(long.render(engine, { signal: controller.signal })), reason);
    assert.ok(Date.now() - started < 2000, 'at once');
    assert.equal(await failure(long.render(engine, { signal: AbortSignal.abort(reason) })), reason);
    assert.equal((await Document.html('<p>Weiter</p>').render(engine)).pages, 1);
  });

  it('saves files, with the shared engine of Fagus', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'fagus save '));
    Fagus.useEngine(engine);
    try {
      const path = join(directory, 'rechnung.pdf');
      const pdf = await Fagus.html('<p>Datei</p>').save(path);

      assert.deepEqual(readFileSync(path), Buffer.from(pdf.bytes));
    } finally {
      Fagus.useEngine(null);
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
