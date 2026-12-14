import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Engine } from '../src/engine.ts';
import { EngineError, FagusError, InvalidArgumentError, RenderError } from '../src/errors.ts';
import { Fagus } from '../src/fagus.ts';
import { VERSION } from '../src/internal/version.ts';
import { Merge } from '../src/merge.ts';
import { Pdf } from '../src/pdf.ts';
import { fake, fakeEngine, nodeEngine, parse } from './fixtures/fake.ts';

interface Request {
  readonly header: Record<string, unknown>;
  readonly blobs: readonly { readonly length: number; readonly sha256: string }[];
}

/** The requests the PHP package makes for the cases below, from `fixtures/requests.php`. */
const php = (JSON.parse(readFileSync(new URL('fixtures/requests.json', import.meta.url), 'utf8')) as { merges: Record<string, Request> }).merges;

const installHint = 'Use the binary that comes with the package (leave out the `binary` option and FAGUS_BINARY), '
  + `or point them at the binary of version ${VERSION}.`;

const bytes = (text: string): Buffer => Buffer.from(text, 'latin1');

// The same merges as in `fixtures/requests.php`, case by case.
const binary = bytes('\x00\xFF\xFE\r\n\x1A%PDF');
const cases: Record<string, Merge> = {
  'every page of each': Merge.of([bytes('%PDF-A'), bytes('%PDF-B')]),
  'pages, a PDF twice, metadata': Merge.of([bytes('A'), bytes('B'), bytes('A')])
    .add(bytes('B'), '2-')
    .add(binary, 3)
    .add(bytes('A'), ' 1 - 3 , 5, 8- ')
    .title('Sammeldruck')
    .author('Buchhaltung', 'Fagus')
    .language('de-DE')
    .created(new Date('2026-11-27T13:00:00.250+01:00'))
    .keepLinks()
    .keepTags(),
  'turned off again': Merge.of([bytes('A')])
    .title('T')
    .title(null)
    .language('de')
    .language(null)
    .author('A')
    .author()
    .keepLinks()
    .keepLinks(false)
    .keepTags()
    .keepTags(false),
};

/** A request as the fixture has it: the header and the length and SHA-256 of each data block. */
function digest([header, blobs]: [Record<string, unknown>, Uint8Array[]]): Request {
  return {
    header,
    blobs: blobs.map((blob) => ({ length: blob.byteLength, sha256: createHash('sha256').update(blob).digest('hex') })),
  };
}

/** The error a promise rejects with. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => assert.fail('It did not fail.'), (error: unknown) => error);
}

describe('merge', () => {
  it('makes the requests the PHP package makes, field by field and block by block', () => {
    assert.deepEqual(Object.keys(cases), Object.keys(php), 'the same cases');
    for (const [name, merge] of Object.entries(cases)) {
      const expected = php[name];
      const actual = digest(merge.request(1));
      assert.equal(JSON.stringify(actual.header), JSON.stringify(expected?.header), name);
      assert.deepEqual(actual.blobs, expected?.blobs, name);
    }
  });

  it('sends that request to the worker as M, with the engine\'s id and limits', async () => {
    const engine = fakeEngine({ knows: ['M'] });
    try {
      const merge = cases['pages, a PDF twice, metadata'] as Merge;
      const pdf = await merge.render(engine);
      const { kind, header, limits } = parse(pdf.bytes);
      const [expected, blobs] = merge.request(1);

      assert.equal(kind, 'M');
      assert.deepEqual(header, { ...expected, ...limits, blobs: blobs.map((blob) => blob.byteLength) });
      assert.equal(pdf.pages, 1);
      assert.deepEqual(pdf.diagnostics, []);
    } finally {
      await engine.close();
    }
  });

  it('sends a PDF given more than once once, and takes the bytes of a rendered PDF', () => {
    const a = bytes('%PDF-A');
    const pdf = new Pdf(bytes('%PDF-rendered'), 1);
    const [header, blobs] = Merge.of([a, pdf, Buffer.from(a), a.subarray(0)]).add(pdf, 1).request(3);

    assert.deepEqual(header, { id: 3, inputs: [{ blob: 0 }, { blob: 1 }, { blob: 0 }, { blob: 0 }, { blob: 1, pages: '1' }] });
    assert.deepEqual(blobs, [a, pdf.bytes]);
    assert.equal(blobs[1], pdf.bytes, 'not copied');
  });

  it('never changes: each method returns a changed copy', () => {
    const merge = Merge.of([bytes('%PDF-A')]);
    const before = JSON.stringify(digest(merge.request(1)));
    const changed = [
      merge.add(bytes('%PDF-B')), merge.addFile(fileURLToPathOf('../../tests/corpus/images/media/pdf/shapes.pdf')),
      merge.title('T'), merge.author('A'), merge.language('de'), merge.created(new Date(0)), merge.keepLinks(), merge.keepTags(),
    ];

    for (const copy of changed) {
      assert.notEqual(copy, merge);
    }
    assert.equal(JSON.stringify(digest(merge.request(1))), before);
    assert.equal(merge.count, 1);
    assert.equal(changed[0]?.count, 2);
    assert.equal(Merge.of().count, 0);
    assert.equal(Fagus.merge([bytes('A'), bytes('B')]).count, 2);
  });

  it('refuses pages that are no page numbers, as the PHP package does', () => {
    for (const [pages, message] of [
      ['0', 'Invalid pages `0`: pages count from 1.'],
      [0, 'Invalid pages `0`: pages count from 1.'],
      ['2,00', 'Invalid pages `2,00`: pages count from 1.'],
      ['3-1', 'Invalid pages `3-1`: a range ends before it begins.'],
      ['1,,2', 'Invalid pages `1,,2`: expected page numbers and ranges like `1-3,5,8-`.'],
      ['-2', 'Invalid pages `-2`: expected page numbers and ranges like `1-3,5,8-`.'],
      [-2, 'Invalid pages `-2`: expected page numbers and ranges like `1-3,5,8-`.'],
      ['1-2-3', 'Invalid pages `1-2-3`: expected page numbers and ranges like `1-3,5,8-`.'],
      ['', 'Invalid pages ``: expected page numbers and ranges like `1-3,5,8-`.'],
      ['letzte', 'Invalid pages `letzte`: expected page numbers and ranges like `1-3,5,8-`.'],
      [' 1', 'Invalid pages ` 1`: expected page numbers and ranges like `1-3,5,8-`.'],
      ['１', 'Invalid pages `１`: expected page numbers and ranges like `1-3,5,8-`.'],
    ] as const) {
      assert.throws(() => Fagus.merge().add(bytes('%PDF-'), pages), (error: unknown) => {
        assert.ok(error instanceof InvalidArgumentError, String(error));
        assert.equal(error.message, message);

        return true;
      });
    }
    assert.equal(Fagus.merge().add(bytes('%PDF-'), ' 1 - 3 , 5, 8- ').count, 1);
    assert.equal(Fagus.merge().add(bytes('%PDF-'), '\t2\n-\x0B4\f,\r7-').count, 1);
    assert.equal(Fagus.merge().add(bytes('%PDF-'), null).request(1)[0]['inputs'] instanceof Array, true);
  });

  it('refuses to render without PDFs', async () => {
    const error = await failure(Fagus.merge().render(fakeEngine()));
    assert.ok(error instanceof InvalidArgumentError);
    assert.equal(error.message, 'There are no PDFs to merge; add them with add() or addFile().');
  });

  it('reads a file when it is added, and only through addFile()', () => {
    const shapes = fileURLToPathOf('../../tests/corpus/images/media/pdf/shapes.pdf');
    const [, blobs] = Fagus.merge().addFile(shapes, 2).request(1);
    assert.deepEqual(blobs, [readFileSync(shapes)]);

    for (const path of [fileURLToPathOf('../../tests/corpus/images/media/fehlt.pdf'), fileURLToPathOf('../../tests/corpus/images/media/pdf')]) {
      assert.throws(() => Fagus.merge().addFile(path), (error: unknown) => {
        assert.ok(error instanceof FagusError && !(error instanceof InvalidArgumentError), String(error));
        assert.equal(error.message, `The PDF file \`${path}\` could not be read.`);

        return true;
      });
    }
  });

  it('refuses values of the wrong type with a TypeError', () => {
    const any = <T>(value: unknown): T => value as T;
    const wrong = (make: () => unknown, message: string): void => {
      assert.throws(make, new TypeError(message));
    };

    // A path, or a PDF as text, is no PDF: the bytes of one are.
    wrong(() => Fagus.merge().add(any('rechnung.pdf')), 'A PDF to merge must be a Uint8Array (or a Buffer), not string.');
    wrong(() => Fagus.merge(any(['%PDF-'])), 'A PDF to merge must be a Uint8Array (or a Buffer), not string.');
    wrong(() => Fagus.merge(any('%PDF-')), 'Merge.of() takes an array of PDFs, not string.');
    wrong(() => Merge.of(any(bytes('%PDF-'))), 'Merge.of() takes an array of PDFs, not Buffer.');
    wrong(() => Merge.of(any(null)), 'Merge.of() takes an array of PDFs, not null.');
    wrong(() => Fagus.merge().add(bytes('%PDF-'), 1.5), 'The pages must be a whole number or a string, not 1.5.');
    wrong(() => Fagus.merge().add(bytes('%PDF-'), any([1, 2])), 'The pages must be a whole number or a string, not array.');
    wrong(() => Fagus.merge().addFile(any(undefined)), 'The path of a PDF file must be a string, not undefined.');
    wrong(() => Fagus.merge().title(any(42)), 'The title must be a string, not number.');
    wrong(() => Fagus.merge().author('A', any(null)), 'An author must be a string, not null.');
    wrong(() => Fagus.merge().created(any('2026-11-27')), 'created() takes a Date, not string.');
    wrong(() => Fagus.merge().keepTags(any('yes')), 'keepTags() takes a boolean, not string.');
    assert.throws(() => Fagus.merge().created(new Date('no date')), new InvalidArgumentError('The creation date is an invalid Date.'));
  });

  it('refuses a binary older than merging before it sends anything, and the worker goes on', async () => {
    const binary = fake({ version: '1.1.0', knows: ['M'] });
    const engine = nodeEngine(binary, { onWarning: () => {} });
    try {
      const { pid } = parse((await Fagus.html('<p>x</p>').render(engine)).bytes);
      const error = await failure(Fagus.merge([bytes('%PDF-')]).render(engine));
      assert.ok(error instanceof EngineError, String(error));
      assert.equal(error.message, `The fagus binary \`${binary}\` (version 1.1.0) cannot merge PDFs, which needs version 1.2.0 or later. ${installHint}`);

      const after = parse((await Fagus.html('<p>x</p>').render(engine)).bytes);
      assert.deepEqual([after.pid, after.n], [pid, 2], 'nothing was sent');
    } finally {
      await engine.close();
    }
  });

  it('takes the answer of a binary that does not know M as one that cannot merge, and the worker goes on', async () => {
    // A binary that claims the package's release, but answers M as a message it does not know.
    const binary = fake();
    const engine = nodeEngine(binary);
    try {
      const { pid } = parse((await Fagus.html('<p>x</p>').render(engine)).bytes);
      const error = await failure(engine.merge(Fagus.merge([bytes('%PDF-')])));
      assert.ok(error instanceof EngineError, String(error));
      assert.equal(error.message, `The fagus binary \`${binary}\` (version ${VERSION}) cannot merge PDFs, which needs version 1.2.0 or later. ${installHint}`);

      const after = parse((await Fagus.html('<p>x</p>').render(engine)).bytes);
      assert.deepEqual([after.pid, after.n], [pid, 2], 'the same worker');
    } finally {
      await engine.close();
    }
  });

  it('refuses to keep links and tags with a binary older than keeping them, and merges without', async () => {
    const binary = fake({ version: '1.2.0', knows: ['M'] });
    const engine = nodeEngine(binary, { onWarning: () => {} });
    try {
      for (const [merge, what] of [
        [Fagus.merge([bytes('%PDF-')]).keepLinks(), 'links'],
        [Fagus.merge([bytes('%PDF-')]).keepTags(), 'tags'],
        [Fagus.merge([bytes('%PDF-')]).keepLinks().keepTags(), 'links and tags'],
      ] as const) {
        const error = await failure(merge.render(engine));
        assert.ok(error instanceof EngineError, String(error));
        assert.equal(
          error.message,
          `The fagus binary \`${binary}\` (version 1.2.0) cannot keep the ${what} of merged PDFs, which needs version 1.3.0 or later. ${installHint}`,
        );
      }
      const { n, kind } = parse((await Fagus.merge([bytes('%PDF-')]).keepLinks(false).render(engine)).bytes);
      assert.deepEqual([n, kind], [1, 'M'], 'nothing was sent before');
    } finally {
      await engine.close();
    }

    const newer = fakeEngine({ version: '1.3.0', knows: ['M'] }, { onWarning: () => {} });
    try {
      const { header } = parse((await Fagus.merge([bytes('%PDF-')]).keepLinks().keepTags().render(newer)).bytes);
      assert.deepEqual([header['keepLinks'], header['keepTags']], [true, true]);
    } finally {
      await newer.close();
    }
  });

  it('rejects with the message of a merge that failed, and the worker goes on', async () => {
    const engine = fakeEngine({ knows: ['M'], fail: [1] });
    try {
      const error = await failure(Fagus.merge([bytes('%PDF-')]).render(engine));
      assert.ok(error instanceof RenderError, String(error));
      assert.equal(error.message, 'the document is broken');
      assert.equal(parse((await Fagus.merge([bytes('%PDF-')]).render(engine)).bytes).n, 2);
    } finally {
      await engine.close();
    }
  });

  it('merges with the shared engine, saves the PDF, and cancels with a signal', async () => {
    const engine = fakeEngine({ knows: ['M'], hang: [2] });
    const directory = mkdtempSync(join(tmpdir(), 'fagus-merge-'));
    try {
      Fagus.useEngine(engine);
      const path = join(directory, 'merged.pdf');
      const pdf = await Fagus.merge([bytes('%PDF-')]).save(path);
      assert.deepEqual(readFileSync(path), Buffer.from(pdf.bytes));

      const reason = new Error('cancelled');
      const controller = new AbortController();
      const merging = Fagus.merge([bytes('%PDF-')]).render(undefined, { signal: controller.signal });
      setTimeout(() => controller.abort(reason), 50);
      assert.equal(await failure(merging), reason);
      assert.equal(parse((await Fagus.merge([bytes('%PDF-')]).render()).bytes).n, 1, 'a new worker');
      await assert.rejects(Fagus.merge([bytes('%PDF-')]).render({} as Engine), new TypeError('render() takes an Engine, or undefined for the shared one, not Object.'));
    } finally {
      Fagus.useEngine(null);
      await engine.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

/** A path relative to this file. */
function fileURLToPathOf(relative: string): string {
  return fileURLToPath(new URL(relative, import.meta.url));
}
