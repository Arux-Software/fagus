import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Diagnostic } from '../src/diagnostic.ts';
import { FagusError, InvalidArgumentError } from '../src/errors.ts';
import { Layout, LayoutBox, LayoutElement, LayoutPage, LayoutRow } from '../src/layout.ts';
import { Pdf } from '../src/pdf.ts';

describe('pdf', () => {
  it('names the file in the disposition', () => {
    assert.equal(Pdf.contentDisposition('inline', 'invoice.pdf'), 'inline; filename="invoice.pdf"');
    assert.equal(Pdf.contentDisposition('attachment', 'invoice.pdf'), 'attachment; filename="invoice.pdf"');
    assert.equal(Pdf.contentDisposition('Inline' as 'inline', 'invoice.pdf'), 'inline; filename="invoice.pdf"');
  });

  it('refuses a disposition it does not know, and a name that is no string', () => {
    assert.throws(
      () => Pdf.contentDisposition('download' as 'inline', 'invoice.pdf'),
      new InvalidArgumentError("Unknown disposition 'download'. The dispositions are 'inline', 'attachment'."),
    );
    assert.throws(
      () => Pdf.contentDisposition(undefined as unknown as 'inline', 'invoice.pdf'),
      new InvalidArgumentError("The disposition must be a string, not undefined. The dispositions are 'inline', 'attachment'."),
    );
    assert.throws(() => Pdf.contentDisposition('inline', 42 as unknown as string), new TypeError('The file name must be a string, not number.'));
  });

  it('owns the memory of its bytes when it comes from the worker', () => {
    // A data block of a frame is a view into the bytes read with it.
    const read = Buffer.from('header%PDF-1.7\n%%EOF\ntrailer');
    const pdf = Pdf.fromReply({ pages: 1 }, read.subarray(6, 21));
    read.fill(0);

    assert.equal(Buffer.from(pdf.bytes).toString(), '%PDF-1.7\n%%EOF\n');
    assert.equal(pdf.bytes.byteOffset, 0);
    assert.equal(pdf.bytes.byteLength, pdf.bytes.buffer.byteLength);
    // A small Buffer is a view into Node's shared pool; the PDF's is not.
    const small = Pdf.fromReply({ pages: 1 }, Buffer.from('%PDF-'));
    assert.equal(small.bytes.buffer.byteLength, 5);
  });

  it('sends a name that is not ASCII as UTF-8, with an ASCII fallback', () => {
    assert.equal(
      Pdf.contentDisposition('inline', 'RechnungÜMärz.pdf'),
      "inline; filename=\"Rechnung_M_rz.pdf\"; filename*=UTF-8''Rechnung%C3%9CM%C3%A4rz.pdf",
    );
    assert.equal(Pdf.contentDisposition('inline', 'a"b%c.pdf'), "inline; filename=\"a_b_c.pdf\"; filename*=UTF-8''a%22b%25c.pdf");
    // As PHP's rawurlencode(), which leaves only the unreserved characters of RFC 3986 alone.
    assert.equal(Pdf.contentDisposition('inline', "Ü (1)!'*~.pdf"), "inline; filename=\"_ (1)!'*~.pdf\"; filename*=UTF-8''%C3%9C%20%281%29%21%27%2A~.pdf");
    // One `_` for each character, also beyond the Basic Multilingual Plane.
    assert.equal(Pdf.contentDisposition('inline', '📄.pdf'), "inline; filename=\"_.pdf\"; filename*=UTF-8''%F0%9F%93%84.pdf");
    // Halves of surrogate pairs, which are no text, as PHP takes bytes that are no UTF-8.
    assert.equal(Pdf.contentDisposition('inline', '\uDFFF\uD800.pdf'), "inline; filename=\"__.pdf\"; filename*=UTF-8''%EF%BF%BD%EF%BF%BD.pdf");
  });

  it('keeps control characters and slashes out of the header', () => {
    assert.equal(Pdf.contentDisposition('inline', '/etc\\passwd\r\nX-Evil: 1.pdf'), 'inline; filename="_etc_passwdX-Evil: 1.pdf"');
    assert.equal(Pdf.contentDisposition('inline', '\n '), 'inline; filename="document.pdf"');
    assert.equal(Pdf.contentDisposition('inline', ''), 'inline; filename="document.pdf"');
  });

  it('reads the answer of the worker', () => {
    const pdf = Pdf.fromReply({
      id: 1,
      pages: 3,
      diagnostics: [{ severity: 'warning', code: 'css.unknown-property', message: 'unknown property', source: '<style> 1', line: 12, column: 3 }],
      timings: { parse: 0.12, layout: 0.44 },
      encrypted: false,
    }, Buffer.from('%PDF-'));

    assert.equal(Buffer.from(pdf.bytes).toString(), '%PDF-');
    assert.equal(pdf.pages, 3);
    assert.deepEqual(pdf.diagnostics, [new Diagnostic('warning', 'css.unknown-property', 'unknown property', '<style> 1', 12, 3)]);
    assert.deepEqual(pdf.timings, { parse: 0.12, layout: 0.44 });
    assert.throws(() => pdf.layout(), new FagusError(
      'The layout was not reported; render the document with reportLayout() to read it, with a fagus binary of this release.',
    ));
    assert.equal(new Pdf(new Uint8Array(), 0).pages, 0, 'a PDF made without rendering, as in tests');
  });

  it('reads where the elements ended up', () => {
    // The example of docs/protocol.md, "Layout".
    const layout = Pdf.fromReply({
      pages: 2,
      layout: {
        pages: [{ width: 595.28, height: 841.89 }, { width: 595.28, height: 841.89 }],
        elements: [
          { id: 'total', tag: 'p', boxes: [{ page: 2, x: 56.69, y: 412.5, width: 481.89, height: 15 }] },
          {
            id: 'items',
            tag: 'table',
            boxes: [
              { page: 1, x: 56.69, y: 120, width: 481.89, height: 665.2 },
              { page: 2, x: 56.69, y: 56.69, width: 481.89, height: 340.5 },
            ],
            rows: [
              { section: 'header', index: 0, boxes: [{ page: 1, x: 56.69, y: 120, width: 481.89, height: 18 }, { page: 2, x: 56.69, y: 56.69, width: 481.89, height: 18 }] },
              { section: 'body', index: 0, id: 'line-1', boxes: [{ page: 1, x: 56.69, y: 138, width: 481.89, height: 18 }] },
            ],
          },
          { id: 'hidden', tag: 'span', boxes: [] },
          { id: 'odd', tag: 'tr', rows: [{ section: 'aside', index: 'x', boxes: [{ page: 1 }, { page: 1 }] }] },
        ],
      },
    }, new Uint8Array()).layout();

    assert.ok(layout instanceof Layout);
    assert.deepEqual(layout.page(2), new LayoutPage(2, 595.28, 841.89));
    assert.equal(layout.page(3), undefined);
    assert.equal(layout.page(0), undefined);
    assert.deepEqual(layout.elements.map((element) => element.id), ['total', 'items', 'hidden', 'odd']);

    const total = layout.element('total');
    assert.ok(total instanceof LayoutElement);
    assert.deepEqual(total.boxes, [new LayoutBox(2, 56.69, 412.5, 481.89, 15)]);
    assert.equal(total.boxes[0]?.bottom(), 427.5);
    assert.equal(total.boxes[0]?.right(), 56.69 + 481.89);
    assert.deepEqual([total.firstPage(), total.lastPage()], [2, 2]);
    assert.deepEqual(total.rows, []);

    const items = layout.element('items');
    assert.deepEqual(items?.pages(), [1, 2]);
    assert.equal(items?.rows[0]?.section, 'header');
    assert.deepEqual(items?.rows[0]?.pages(), [1, 2], 'a header row that repeats');
    assert.equal(items?.rows[0]?.id, undefined);
    assert.equal(items?.rows[1]?.id, 'line-1');
    assert.deepEqual(items?.rowsOnPage(1).map((row) => row.section), ['header', 'body']);
    assert.deepEqual(items?.rowsOnPage(2).map((row) => row.section), ['header']);

    const hidden = layout.element('hidden');
    assert.deepEqual(hidden?.pages(), []);
    assert.equal(hidden?.firstPage(), undefined);
    assert.equal(hidden?.lastPage(), undefined);
    assert.equal(layout.element('missing'), undefined);

    // What a newer worker might send reads with defaults.
    assert.deepEqual(layout.element('odd')?.rows, [new LayoutRow('body', 0, undefined, [new LayoutBox(1, 0, 0, 0, 0), new LayoutBox(1, 0, 0, 0, 0)])]);
    assert.deepEqual(layout.element('odd')?.rows[0]?.pages(), [1]);
  });

  it('saves the file, and says where it could not', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'fagus pdf '));
    try {
      const pdf = new Pdf(Buffer.from('%PDF-1.7\n%%EOF\n'), 1);
      const path = join(directory, 'rechnung.pdf');
      await pdf.save(path);
      assert.equal(readFileSync(path, 'utf8'), '%PDF-1.7\n%%EOF\n');

      for (const empty of ['', 'a\0b']) {
        await assert.rejects(pdf.save(empty), (error) => error instanceof InvalidArgumentError && error.message.startsWith('The path to save the PDF to '));
      }
      await assert.rejects(pdf.save(1 as unknown as string), new TypeError('The path to save the PDF to must be a string, not number.'));

      const missing = join(directory, 'fehlt', 'rechnung.pdf');
      await assert.rejects(pdf.save(missing), (error) => {
        assert.ok(error instanceof FagusError);
        assert.equal(error.message, `The PDF could not be written to \`${missing}\`.`);
        assert.equal((error.cause as NodeJS.ErrnoException).code, 'ENOENT');

        return true;
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
