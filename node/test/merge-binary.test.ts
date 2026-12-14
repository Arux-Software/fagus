import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { Engine } from '../src/engine.ts';
import { RenderError } from '../src/errors.ts';
import { Fagus } from '../src/fagus.ts';
import { Merge } from '../src/merge.ts';

// The real binary, built from this repository (`cargo build --release`) or of the package's
// release. Without one these tests are skipped; the stand-in of `merge.test.ts` covers the
// protocol.
const binary = process.env['FAGUS_BINARY'];
const skip = binary === undefined || binary === '' ? 'FAGUS_BINARY is not set to a fagus binary.' : false;

const repository = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const media = (name: string): string => repository(`tests/corpus/images/media/pdf/${name}`);

/** The bytes of a PDF as Latin-1 text, so that a byte is a character. */
function text(pdf: Uint8Array): string {
  return Buffer.from(pdf).toString('latin1');
}

/** The bytes of a PDF followed by the decoded contents of its Flate streams. */
function decoded(pdf: Uint8Array): string {
  const bytes = Buffer.from(pdf);
  let decoded = bytes.toString('latin1');
  for (const match of decoded.matchAll(/\/Length (\d+)[^<>]*>>\s*stream\r?\n/g)) {
    const start = match.index + match[0].length;
    try {
      decoded += inflateSync(bytes.subarray(start, start + Number(match[1]))).toString('latin1');
    } catch {
      // A stream that is not compressed is there as it is.
    }
  }

  return decoded;
}

/** The error a promise rejects with. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => assert.fail('It did not fail.'), (error: unknown) => error);
}

describe('PDFs merged by the binary', { skip }, () => {
  const engine = new Engine({ fontDirectories: [repository('tests/fonts')], onWarning: () => {} });
  after(() => engine.close());

  it('merges PDFs and rendered PDFs, some of their pages, and files', async () => {
    const invoice = await Fagus.html('<p style="break-after: page">Rechnung</p><p>Seite 2</p>').render(engine);
    const terms = (await Fagus.html('<p>AGB</p>').pdfA('3b').render(engine)).bytes;

    const pdf = await Fagus.merge([invoice, terms]).render(engine);
    assert.equal(text(pdf.bytes).slice(0, 8), '%PDF-1.7');
    assert.equal(pdf.pages, 3);
    assert.deepEqual(pdf.diagnostics, []);
    assert.ok('pdf' in pdf.timings);

    // Some pages, a file, and the same PDF more than once.
    const merged = await Merge.of()
      .add(invoice, '2')
      .add(terms)
      .addFile(media('shapes.pdf'), 2)
      .add(invoice, '1-')
      .render(engine);
    assert.equal(merged.pages, 5);
    assert.equal((await engine.merge(Fagus.merge([invoice]).add(invoice, ' 2 , 1-2 '))).pages, 5);
  });

  it('writes the metadata it is given, and the same bytes without a date', async () => {
    const pdfs = [await Fagus.html('<p>Eins</p>').render(engine), await Fagus.html('<p>Zwei</p>').render(engine)];
    const merge = Fagus.merge(pdfs).title('Sammeldruck').author('Buchhaltung', 'Fagus').language('de-DE');

    const first = (await merge.render(engine)).bytes;
    assert.deepEqual((await merge.render(engine)).bytes, first);
    const written = decoded(first);
    for (const value of ['Sammeldruck', 'Buchhaltung', 'de-DE']) {
      assert.ok(written.includes(value), `${value} is in the merged PDF`);
    }
    assert.ok(!decoded((await Fagus.merge(pdfs).render(engine)).bytes).includes('Sammeldruck'), 'nothing is taken from the PDFs');

    const dated = (await merge.created(new Date('2026-11-27T12:00:00Z')).render(engine)).bytes;
    assert.notDeepEqual(dated, first);
    assert.deepEqual((await merge.created(new Date('2026-11-27T13:00:00+01:00')).render(engine)).bytes, dated);

    const directory = mkdtempSync(join(tmpdir(), 'fagus-merge-'));
    try {
      const path = join(directory, 'merged.pdf');
      assert.equal((await merge.save(path, engine)).pages, 2);
      assert.deepEqual(new Uint8Array(readFileSync(path)), new Uint8Array(first));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('says which PDF it cannot merge and why, and the engine goes on', async () => {
    const good = await Fagus.html('<p>Eins</p>').render(engine);
    for (const [merge, message] of [
      [Fagus.merge([good, Buffer.from('kein PDF')]), 'the PDF at index 1 cannot be read: it is not a PDF file (it has no `%PDF-` header)'],
      [Fagus.merge([good]).addFile(media('restricted.pdf')), 'the PDF at index 1 is encrypted; only PDFs without encryption can be merged'],
      [Fagus.merge().addFile(media('locked.pdf')), 'the PDF at index 0 is encrypted; only PDFs without encryption can be merged'],
      [Fagus.merge().add(good, '2'), 'the PDF at index 0 has 1 page, not page 2'],
    ] as const) {
      const error = await failure(merge.render(engine));
      assert.ok(error instanceof RenderError, String(error));
      assert.equal(error.message, message);
      assert.deepEqual(error.diagnostics, []);
    }

    assert.equal((await Fagus.merge([good, good]).render(engine)).pages, 2);
  });

  it('keeps links and tags when asked', async () => {
    const letter = await Fagus.html('<!doctype html><html lang=de><title>Brief</title><h1>Brief</h1><p><a href="https://example.com/">Beispiel</a></p>')
      .accessible()
      .render(engine);
    const merge = Fagus.merge([letter, letter]).title('Briefe');

    const plain = (await merge.render(engine)).bytes;
    const kept = await merge.keepLinks().keepTags().render(engine);
    assert.equal(kept.pages, 2);
    assert.notDeepEqual(kept.bytes, plain);
    assert.ok(decoded(kept.bytes).includes('/StructTreeRoot'), 'tagged');
    assert.ok(!decoded(plain).includes('/StructTreeRoot'), 'untagged');
    const link = `/URI<${Buffer.from('https://example.com/').toString('hex').toUpperCase()}>`;
    assert.ok(decoded(kept.bytes).includes(link), 'with the link');
    assert.ok(!decoded(plain).includes('/S/URI'), 'without the link');
    assert.notDeepEqual((await merge.keepLinks().render(engine)).bytes, kept.bytes);
    assert.deepEqual((await merge.keepLinks().keepTags().keepLinks(false).keepTags(false).render(engine)).bytes, plain);

    // The merged PDF of PDF/UA-1 files that keeps their tags is PDF/UA-1, which needs a title.
    const error = await failure(Fagus.merge([letter]).keepTags().render(engine));
    assert.ok(error instanceof RenderError, String(error));
    assert.equal(error.message, 'the document does not meet PDF/UA-1: the merged PDF of PDF/UA-1 files that keeps their tags needs a title');
  });
});
