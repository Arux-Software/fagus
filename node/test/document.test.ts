import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Diagnostic } from '../src/diagnostic.ts';
import { Document, type ManyResolver, type Resolver } from '../src/document.ts';
import { Engine } from '../src/engine.ts';
import { EngineError, FagusError, InvalidArgumentError, RenderError } from '../src/errors.ts';
import { Fagus } from '../src/fagus.ts';
import { Pdf } from '../src/pdf.ts';
import { Signature, type RevocationResolver, type Signer, type Timestamper } from '../src/signature.ts';
import { ended, fakeEngine, parse, type Report } from './fixtures/fake.ts';

interface Request {
  readonly header: Record<string, unknown>;
  readonly blobs: readonly { readonly length: number; readonly sha256: string }[];
}

/** The requests the PHP package makes for the cases below, from `fixtures/requests.php`. */
const php = (JSON.parse(readFileSync(new URL('fixtures/requests.json', import.meta.url), 'utf8')) as { documents: Record<string, Request> }).documents;

// The same documents as in `fixtures/requests.php`, case by case.
const binary = Buffer.from('\x00\xFF\xFE\r\n\x1A%PDF', 'latin1');
const resolver: Resolver = () => null;
const many: ManyResolver = () => ({});
const pkcs12 = fileURLToPath(new URL('../../tests/signing/rsa.p12', import.meta.url));
const pem = readFileSync(new URL('../../tests/signing/rsa.pem', import.meta.url), 'utf8');
const signer: Signer = () => new Uint8Array();
const timestamper: Timestamper = () => new Uint8Array();
const revocation: RevocationResolver = () => [];
const cases: Record<string, Document> = {
  'html': Document.html('<p>x</p>'),
  'xhtml with directories': Document.xhtml('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Größe</p></body></html>')
    .baseDirectory('/app/resources/pdf/invoices')
    .root('/app/resources/pdf'),
  'stylesheets and resources': Document.html('<link rel=stylesheet href=a.css><img src=logo.png>')
    .stylesheet('p { color: red }')
    .resource('logo.png', binary)
    .stylesheet(Buffer.from('h1 { color: blue }'), 'app.css')
    .resource('42', 'a number as URL')
    .resource('a.css', 'p { margin: 0 }')
    .resource('logo.png', 'replaced, in its place'),
  'resolver': Document.html('<img src=a.png>').resolver(resolver),
  'resolveMany': Document.html('<img src=a.png>').resolveMany(many),
  'resolveMany then resolver': Document.html('<img src=a.png>').resolveMany(many).resolver(resolver),
  'options': Document.html('<p>x</p>')
    .pdfA('3B' as '3b')
    .tagged(false)
    .accessible()
    .forms()
    .imageQuality(80)
    .reportLayout()
    .strict(),
  'options turned off again': Document.html('<p>x</p>')
    .pdfA('2u')
    .accessible()
    .accessible(false)
    .forms()
    .forms(false)
    .imageQuality(30)
    .imageQuality(null)
    .reportLayout()
    .reportLayout(false),
  'attachments': Document.html('<p>x</p>')
    .attach('daten.bin', binary)
    .attach('notiz.txt', 'Danke!', { mime: 'text/plain', relationship: 'supplement', description: 'Eine Notiz' })
    .attach('leer.csv', '', { mime: 'text/csv', relationship: 'data', description: '' }),
  'factur-x': Document.html('<p>Rechnung</p>')
    .facturX('<rsm:CrossIndustryInvoice/>', { profile: 'xrechnung', version: '3.0', description: 'XRechnung Invoice' }),
  'factur-x from the XML': Document.html('<p>Rechnung</p>').pdfA('3a').facturX('<x/>'),
  'encryption': Document.html('<p>x</p>').encrypt({ userPassword: 'user', ownerPassword: 'owner', permissions: ['print', 'COPY' as 'copy'] }),
  'encryption by the owner, reading only': Document.html('<p>x</p>').encrypt({ ownerPassword: 'owner', permissions: [] }),
  'encryption with an empty user password': Document.html('<p>x</p>').encrypt({ userPassword: '', ownerPassword: 'owner' }),
  'initial view': Document.html('<p>x</p>')
    .initialView({ pageMode: 'outlines', pageLayout: 'two-column-right', zoom: 'fit-width', page: 2, fitWindow: true }),
  'initial view with a zoom in percent': Document.html('<p>x</p>').initialView({ zoom: 150.5, centerWindow: true }),
  'initial view left to the viewer again': Document.html('<p>x</p>').initialView({ page: 3 }).initialView(),
  'created': Document.html('<p>x</p>').created(new Date('2026-11-02T13:00:00.750+01:00')),
  'everything': Document.html('<!doctype html><html lang="de"><title>Alles</title><p>Grüße</p>')
    .baseDirectory('/srv/pdf')
    .stylesheet('p { color: red }', 'one.css')
    .resource('a.png', 'A')
    .attach('a.txt', 'first attachment')
    .facturX('<x/>', { profile: 'basic' })
    .resource('b.png', 'B')
    .stylesheet('p { color: blue }', 'two.css')
    .attach('b.txt', 'second attachment', { mime: 'text/plain', relationship: 'source' })
    .resolver(resolver)
    .pdfA('3u')
    .imageQuality(100)
    .reportLayout()
    .initialView({ pageMode: 'attachments', zoom: 100 })
    .created(new Date('2026-01-31T23:59:59-05:00')),
  'signed with a PKCS#12 file': Document.html('<p>x</p><div id=signature>Signiert</div>')
    .sign(Signature.fromPkcs12(pkcs12, 'fagus-test-only')
      .name('Rechnungsstelle')
      .reason('Rechnung')
      .location('Berlin')
      .contactInfo('rechnung@example.com')
      .time(new Date('2026-11-20T10:00:00.500+01:00'))
      .certify('fill-forms')
      .visibleAt({ page: 1, x: 0, y: 0, width: 10, height: 10 })
      .visibleOn('signature')),
  'signed by a signer, encrypted, long-term': Document.html('<p>x</p>')
    .encrypt({ userPassword: 'user' })
    .stylesheet('p { color: red }')
    .sign(Signature.withSigner([pem, binary], signer)
      .timestamp(timestamper)
      .revocation(revocation)
      .archiveTimestamp()
      .visibleOn('signature')
      .visibleAt({ page: 2, x: 10.5, y: 20, width: 100, height: 40.25 })
      .reason('Gehaltsabrechnung'))
    .resource('a.png', 'A'),
};

/** A request as the fixture has it: the header and the length and SHA-256 of each data block. */
function digest([header, blobs]: [Record<string, unknown>, Uint8Array[]]): Request {
  return {
    header,
    blobs: blobs.map((blob) => ({ length: blob.byteLength, sha256: createHash('sha256').update(blob).digest('hex') })),
  };
}

/** Renders with a stand-in and returns what it tells about the request. */
async function report(document: Document, engine: Engine): Promise<Report> {
  return parse((await document.render(engine)).bytes);
}

describe('document', () => {
  it('makes the requests the PHP package makes, field by field and block by block', () => {
    assert.deepEqual(Object.keys(cases), Object.keys(php), 'the same cases');
    for (const [name, document] of Object.entries(cases)) {
      const expected = php[name];
      const actual = digest(document.request(1));
      // In the same order of fields too, as JSON.stringify() keeps the order of keys.
      assert.equal(JSON.stringify(actual.header), JSON.stringify(expected?.header), name);
      assert.deepEqual(actual.blobs, expected?.blobs, name);
    }
  });

  it('sends that request to the worker, with the engine\'s id and limits', async () => {
    const engine = fakeEngine();
    try {
      const document = cases['everything'] as Document;
      const { header, limits } = await report(document, engine);
      const [expected, blobs] = document.request(1);

      assert.deepEqual(limits, { timeLimit: 54000 });
      assert.deepEqual(header, { ...expected, ...limits, blobs: blobs.map((blob) => blob.byteLength) });
    } finally {
      await engine.close();
    }
  });

  it('never changes: each method returns a changed copy', () => {
    const document = Document.html('<p>x</p>');
    const before = JSON.stringify(digest(document.request(1)));
    const changed = [
      document.baseDirectory('/a'), document.root('/'), document.stylesheet('p {}'), document.resource('a', 'b'),
      document.resolver(resolver), document.resolveMany(many), document.pdfA(), document.tagged(false),
      document.accessible(), document.imageQuality(50), document.forms(), document.attach('a', 'b'),
      document.facturX('<x/>'), document.encrypt({ userPassword: 'u' }), document.initialView({ page: 1 }),
      document.created(new Date(0)), document.strict(), document.reportLayout(),
      document.sign(Signature.withSigner([pem], signer)),
    ];

    for (const copy of changed) {
      assert.notEqual(copy, document);
    }
    assert.equal(JSON.stringify(digest(document.request(1))), before);
    assert.equal(Fagus.html('<p>x</p>').request(1)[0]['xhtml'], undefined);
    assert.equal(Fagus.xhtml('<p/>').request(1)[0]['xhtml'], true);
  });

  it('takes the date of creation in UTC, to the second, as it was when given', () => {
    const date = new Date('2026-11-02T13:00:00.999+01:00');
    const document = Document.html('<p>x</p>').created(date);
    date.setFullYear(2000);

    assert.equal(document.request(1)[0]['created'], '2026-11-02T12:00:00Z');
  });

  it('refuses values it cannot use, as the PHP package does', () => {
    const document = Document.html('<p>x</p>');
    const invalid = (make: () => unknown, message: string): void => {
      assert.throws(make, (error: unknown) => {
        assert.ok(error instanceof InvalidArgumentError, String(error));
        assert.ok(error instanceof FagusError);
        assert.equal(error.message, message);

        return true;
      });
    };

    invalid(() => document.pdfA('4z' as '4'), "Unknown PDF/A level '4z'. The levels are '1b', '2b', '2u', '2a', '3b', '3u', '3a', '4', '4e', '4f'.");
    for (const quality of [0, 101, -5]) {
      invalid(() => document.imageQuality(quality), `The image quality must be between 1 and 100 or null, not ${quality}.`);
    }
    invalid(() => document.facturX('<x/>', { version: ' ' }), 'The invoice version must not be empty.');
    invalid(() => document.facturX('<x/>', { description: '\t\n' }), 'The invoice description must not be empty.');
    invalid(() => document.facturX('<x/>', { profile: 'zugferd' as 'basic' }), "Unknown invoice profile 'zugferd'. The profiles are 'minimum', 'basicwl', 'basic', 'en16931', 'extended', 'xrechnung'.");
    invalid(() => document.encrypt(), 'Encryption needs a user password or an owner password.');
    invalid(() => document.encrypt({ userPassword: '', ownerPassword: null }), 'Encryption needs a user password or an owner password.');
    invalid(
      () => document.encrypt({ userPassword: 'user', permissions: ['everything' as 'print'] }),
      "Unknown permission 'everything'. The permissions are 'print', 'print-low-quality', 'modify', 'copy', 'annotate', 'fill-forms', 'assemble'.",
    );
    // A value of another type is an unknown value too, in every option that takes a name.
    invalid(
      () => document.encrypt({ userPassword: 'user', permissions: [7 as unknown as 'print'] }),
      "The permission must be a string, not number. The permissions are 'print', 'print-low-quality', 'modify', 'copy', 'annotate', 'fill-forms', 'assemble'.",
    );
    invalid(() => document.pdfA(null as unknown as '4'), "The PDF/A level must be a string, not null. The levels are '1b', '2b', '2u', '2a', '3b', '3u', '3a', '4', '4e', '4f'.");
    invalid(() => document.initialView({ pageMode: ['none'] as unknown as 'none' }), "The page mode must be a string, not array. The page modes are 'none', 'outlines', 'thumbnails', 'full-screen', 'attachments', 'layers'.");
    invalid(() => document.attach('a', 'b', { relationship: 'parent' as 'data' }), "Unknown relationship 'parent'. The relationships are 'source', 'data', 'alternative', 'supplement', 'unspecified'.");
    invalid(() => document.attach('a', 'b', { relationship: 1 as unknown as 'data' }), "The relationship must be a string, not number. The relationships are 'source', 'data', 'alternative', 'supplement', 'unspecified'.");
    invalid(() => document.attach('', 'b'), 'The name of an attachment must have more than white space and no control characters, not "".');
    invalid(() => document.attach(' \t', 'b'), 'The name of an attachment must have more than white space and no control characters, not " \\t".');
    invalid(() => document.attach('data\n.csv', 'b'), 'The name of an attachment must have more than white space and no control characters, not "data\\n.csv".');
    invalid(() => document.initialView({ pageMode: 'sidebar' as 'none' }), "Unknown page mode 'sidebar'. The page modes are 'none', 'outlines', 'thumbnails', 'full-screen', 'attachments', 'layers'.");
    invalid(() => document.initialView({ pageLayout: 'grid' as 'one-column' }), "Unknown page layout 'grid'. The page layouts are 'single-page', 'one-column', 'two-column-left', 'two-column-right', 'two-page-left', 'two-page-right'.");
    invalid(() => document.initialView({ zoom: 0 }), "The zoom must be a number of percent above 0, 'fit-page' or 'fit-width', not 0.");
    invalid(() => document.initialView({ zoom: -50 }), "The zoom must be a number of percent above 0, 'fit-page' or 'fit-width', not -50.");
    invalid(() => document.initialView({ zoom: Infinity }), "The zoom must be a number of percent above 0, 'fit-page' or 'fit-width', not Infinity.");
    invalid(() => document.initialView({ zoom: 'fit' as 'fit-page' }), "The zoom must be a number of percent above 0, 'fit-page' or 'fit-width', not 'fit'.");
    invalid(() => document.initialView({ zoom: Number.NaN }), "The zoom must be a number of percent above 0, 'fit-page' or 'fit-width', not NaN.");
    invalid(() => document.initialView({ zoom: '100' as 'fit-page' }), "The zoom must be a number of percent above 0, 'fit-page' or 'fit-width', not '100'.");
    invalid(() => document.initialView({ zoom: true as unknown as 'fit-page' }), "The zoom must be a number of percent above 0, 'fit-page' or 'fit-width', not boolean.");
    invalid(() => document.initialView({ page: 0 }), 'The page to open at must be at least 1, not 0.');
    invalid(() => document.created(new Date('no date')), 'The creation date is an invalid Date.');
  });

  it('takes the values of options in any case, as the protocol writes them', () => {
    const [header] = Document.html('<p>x</p>')
      .pdfA('4F' as '4f')
      .attach('a', 'b', { relationship: 'Source' as 'source' })
      .facturX('<x/>', { profile: 'EN16931' as 'en16931' })
      .initialView({ pageMode: 'Full-Screen' as 'full-screen', zoom: 'FIT-PAGE' as 'fit-page' })
      .request(1);

    assert.equal(header['conformance'], '4f');
    assert.equal((header['attachments'] as { relationship: string }[])[0]?.relationship, 'source');
    assert.deepEqual(header['facturX'], { blob: 2, profile: 'en16931' });
    assert.deepEqual(header['view'], { pageMode: 'full-screen', zoom: 'fit-page' });
  });

  it('refuses values of the wrong type with a TypeError, as PHP does', async () => {
    const document = Document.html('<p>x</p>');
    const wrong = (make: () => unknown, message: string): void => {
      assert.throws(make, new TypeError(message));
    };
    const any = <T>(value: unknown): T => value as T;

    wrong(() => Document.html(any(42)), 'The HTML must be a string or a Uint8Array, not number.');
    wrong(() => document.stylesheet(any(null)), 'The style sheet must be a string or a Uint8Array, not null.');
    wrong(() => document.resource('logo.png', any({})), 'The data of `logo.png` must be a string or a Uint8Array, not Object.');
    wrong(() => document.baseDirectory(any(undefined)), 'The base directory must be a string, not undefined.');
    wrong(() => document.resolver(any('fetch')), 'resolver() takes a function, not string.');
    wrong(() => document.resolveMany(any(null)), 'resolveMany() takes a function, not null.');
    wrong(() => document.forms(any('false')), 'forms() takes a boolean, not string.');
    wrong(() => document.imageQuality(80.5), 'The image quality must be a whole number or null, not 80.5.');
    wrong(() => document.initialView({ page: 1.5 }), 'The page to open at must be a whole number, not 1.5.');
    wrong(() => document.created(any('2026-11-02')), 'created() takes a Date, not string.');
    wrong(() => document.encrypt({ userPassword: 'u', permissions: any('print') }), 'The permissions must be an array, or null, not string.');
    wrong(() => document.sign(any({})), 'sign() takes a Signature, not Object.');
    wrong(() => document.attach(any(1), 'b'), 'The name of an attachment must be a string, not number.');
    // A render with the options where the engine goes.
    await assert.rejects(document.render(any({ signal: AbortSignal.abort() })), new TypeError('render() takes an Engine, or undefined for the shared one, not Object.'));
  });

  it('answers one question at a time through the resolver', async () => {
    const engine = fakeEngine({ ask: ['a.png', 'b.png', 'c.png'] });
    try {
      const asked: string[] = [];
      const { answers, header } = await report(Document.html('<p>x</p>').resolver(async (url) => {
        asked.push(url);

        return url === 'a.png' ? 'A' : url === 'b.png' ? undefined : Buffer.from('C');
      }), engine);

      assert.equal(header['ask'], true);
      assert.equal(header['askMany'], true);
      assert.deepEqual(asked, ['a.png', 'b.png', 'c.png']);
      assert.deepEqual(answers, { 'a.png': 'A', 'b.png': null, 'c.png': 'C' });
      // Without a resolver the document does not allow questions.
      assert.deepEqual((await report(Document.html('<p>x</p>'), engine)).answers, {});
    } finally {
      await engine.close();
    }
  });

  it('answers many questions at once through a resolver for one, called for all of them at once', async () => {
    const engine = fakeEngine({ askMany: ['a.css', 'b.png', 'c.png', 'd.png'], ask: ['e.css'] });
    try {
      const called: string[] = [];
      const waiting = new Set<string>();
      let overlapped = 0;
      const document = Document.html('<p>x</p>').resolver(async (url) => {
        called.push(url);
        waiting.add(url);
        overlapped = Math.max(overlapped, waiting.size);
        // The answers come back in another order than the questions.
        await new Promise((resolve) => setTimeout(resolve, url === 'a.css' ? 30 : 5));
        waiting.delete(url);

        return url === 'c.png' ? null : `data of ${url}`;
      });

      const { answers } = await report(document, engine);

      assert.deepEqual(called, ['a.css', 'b.png', 'c.png', 'd.png', 'e.css'], 'in the order of the questions');
      assert.equal(overlapped, 4, 'without waiting for one answer before the next call');
      assert.deepEqual(answers, { 'a.css': 'data of a.css', 'b.png': 'data of b.png', 'c.png': null, 'd.png': 'data of d.png', 'e.css': 'data of e.css' });
    } finally {
      await engine.close();
    }
  });

  it('answers many questions at once through resolveMany, with a Map, an object or a promise', async () => {
    const engine = fakeEngine({ askMany: ['a.css', 'b.png', 'c.png'], ask: ['d.css'] });
    try {
      const batches: string[][] = [];
      const answers: Record<string, unknown>[] = [];
      for (const answer of [
        (urls: string[]) => new Map(urls.filter((url) => url !== 'b.png').map((url) => [url, `data of ${url}`])),
        (urls: string[]) => Object.fromEntries(urls.map((url) => [url, url === 'b.png' ? null : Buffer.from(`data of ${url}`)])),
        async (urls: string[]) => {
          await new Promise((resolve) => setTimeout(resolve, 5));

          return Object.fromEntries(urls.filter((url) => url !== 'b.png').map((url) => [url, `data of ${url}`]));
        },
      ]) {
        const document = Document.html('<p>x</p>').resolveMany((urls) => {
          batches.push(urls);

          return answer(urls);
        });
        answers.push((await report(document, engine)).answers);
      }

      // The URLs of the `Q` together, then each URL the worker asks for alone as a list of one.
      assert.deepEqual(batches, [1, 2, 3].flatMap(() => [['a.css', 'b.png', 'c.png'], ['d.css']]));
      for (const found of answers) {
        assert.deepEqual(found, { 'a.css': 'data of a.css', 'b.png': null, 'c.png': 'data of c.png', 'd.css': 'data of d.css' });
      }
    } finally {
      await engine.close();
    }
  });

  it('asks a resolver for many one URL at a time when the worker asks with ?', async () => {
    // As a binary older than `askMany` does for every resource, and a newer one for those that
    // only show while others are read.
    const engine = fakeEngine({ ask: ['a.png', 'b.png', 'c.png'] });
    try {
      const asked: string[][] = [];
      const { answers } = await report(Document.html('<p>x</p>').resolveMany((urls) => {
        asked.push(urls);

        return { 'a.png': 'A', 'c.png': 'C' };
      }), engine);

      assert.deepEqual(asked, [['a.png'], ['b.png'], ['c.png']]);
      assert.deepEqual(answers, { 'a.png': 'A', 'b.png': null, 'c.png': 'C' });
    } finally {
      await engine.close();
    }
  });

  it('fails with what a resolver throws, and a new worker takes over', async () => {
    const engine = fakeEngine({ askMany: ['a.png'] });
    try {
      const before = await report(Document.html('<p>x</p>'), engine);
      const failure = new Error('Kein Zugriff');
      for (const document of [
        Document.html('<p>x</p>').resolver(() => {
          throw failure;
        }),
        Document.html('<p>x</p>').resolver(() => Promise.reject(failure)),
        Document.html('<p>x</p>').resolveMany(() => {
          throw failure;
        }),
      ]) {
        await assert.rejects(document.render(engine), (error) => error === failure);
      }
      const after = await report(Document.html('<p>x</p>'), engine);
      assert.notEqual(after.pid, before.pid, 'a new worker');
    } finally {
      await engine.close();
    }
  });

  it('stops the worker when a resolver does not answer within the timeout, and goes on', async () => {
    const message = (what: string): string => `The callback that answers ${what} did not answer within 0.3 seconds, the engine's \`timeout\`, `
      + 'and the fagus worker was stopped. Let the callback give up sooner, with an AbortSignal for what it waits for '
      + '(`AbortSignal.timeout()`), or raise `timeout`.';
    const never = (): Promise<never> => new Promise<never>(() => {});
    for (const [settings, document, what] of [
      [{ ask: ['a.png'] }, Document.html('<p>x</p>').resolver(never), 'a request for a resource (`resolver()`)'],
      [{ askMany: ['a.png', 'b.png'] }, Document.html('<p>x</p>').resolver(never), 'a request for resources (`resolver()` or `resolveMany()`)'],
      [{ askMany: ['a.png'] }, Document.html('<p>x</p>').resolveMany(never), 'a request for resources (`resolver()` or `resolveMany()`)'],
    ] as const) {
      const engine = fakeEngine(settings, { timeout: 0.3 });
      try {
        const { pid } = await report(Document.html('<p>x</p>'), engine);
        await assert.rejects(document.render(engine), new EngineError(message(what)));
        assert.ok(await ended(pid), 'the worker was stopped');
        const after = await report(Document.html('<p>x</p>').resolver(() => 'data'), engine);
        assert.notEqual(after.pid, pid, 'a new worker');
        assert.equal(after.n, 1);
      } finally {
        await engine.close();
      }
    }
  });

  it('refuses an answer of a resolver that is not data', async () => {
    const engine = fakeEngine({ askMany: ['bild.png'] });
    const any = <T>(value: unknown): T => value as T;
    try {
      await assert.rejects(
        Document.html('<p>x</p>').resolveMany(() => any({ 'bild.png': 42 })).render(engine),
        new TypeError('The callback of resolveMany() must return the data of `bild.png` as a string or a Uint8Array, number returned.'),
      );
      await assert.rejects(
        Document.html('<p>x</p>').resolveMany(() => any(['bild.png'])).render(engine),
        new TypeError('The callback of resolveMany() must return the data by URL, in a Map or an object, array returned.'),
      );
      await assert.rejects(
        Document.html('<p>x</p>').resolver(() => any(true)).render(engine),
        new TypeError('The callback of resolver() must return the data of `bild.png` as a string or a Uint8Array, boolean returned.'),
      );
      assert.equal((await Document.html('<p>x</p>').render(engine)).pages, 1, 'a new worker takes over');
    } finally {
      await engine.close();
    }
  });

  it('refuses the PDF of a binary that ignored encryption or forms', async () => {
    // The stand-in, like a binary older than these options, answers without `encrypted` and `forms`.
    const engine = fakeEngine();
    try {
      for (const [document, message] of [
        [
          Document.html('<p>x</p>').encrypt({ userPassword: 'user' }),
          'The fagus binary cannot encrypt PDFs and wrote the PDF without a password. Install the binary of the same release.',
        ],
        [
          Document.html('<input name=x>').forms(),
          'The fagus binary cannot make form fields and wrote the controls as they look. Install the binary of the same release.',
        ],
      ] as const) {
        await assert.rejects(document.render(engine), (error) => error instanceof EngineError && error.message === message);
      }
    } finally {
      await engine.close();
    }

    // A binary that confirms them hands the PDF out.
    const confirming = fakeEngine({ reply: { encrypted: true, forms: true } });
    try {
      const pdf = await Document.html('<input name=x>').forms().encrypt({ ownerPassword: 'owner' }).render(confirming);
      assert.equal(pdf.pages, 1);
    } finally {
      await confirming.close();
    }
  });

  it('fails in strict mode when the PDF has diagnostics', async () => {
    const diagnostics = [
      { severity: 'warning', code: 'css.unknown-property', message: 'unknown property `colr`; the declaration is ignored', source: '<style> 1', line: 1, column: 5 },
      { severity: 'warning', code: 'resource.not-loaded', message: 'image `logo.png` could not be loaded', source: 'resources' },
    ];
    const engine = fakeEngine({ reply: { diagnostics } });
    try {
      const document = Document.html('<p>x</p>');
      assert.deepEqual((await document.render(engine)).diagnostics.map(String), [
        '<style> 1:1:5: warning[css.unknown-property]: unknown property `colr`; the declaration is ignored',
        'resources: warning[resource.not-loaded]: image `logo.png` could not be loaded',
      ]);

      const error = await document.strict().render(engine).then(() => undefined, (error: unknown) => error);
      assert.ok(error instanceof RenderError, String(error));
      assert.equal(
        error.message,
        '2 diagnostics in strict mode:\n<style> 1:1:5: warning[css.unknown-property]: unknown property `colr`; the declaration is ignored\n'
          + 'resources: warning[resource.not-loaded]: image `logo.png` could not be loaded',
      );
      assert.deepEqual(error.diagnostics, diagnostics.map((diagnostic) => Diagnostic.fromJson(diagnostic)));
      assert.equal((await document.strict().strict(false).render(engine)).diagnostics.length, 2);
    } finally {
      await engine.close();
    }
  });

  it('rejects with the message and diagnostics of a document that failed', async () => {
    const engine = fakeEngine({ fail: [1] });
    try {
      const error = await Document.html('<p>x</p>').render(engine).then(() => undefined, (error: unknown) => error);

      assert.ok(error instanceof RenderError, String(error));
      assert.equal(error.message, 'the document is broken');
      assert.deepEqual(error.diagnostics.map(String), ['<fake>:1:2: error[fake.broken]: broken']);
    } finally {
      await engine.close();
    }
  });

  it('reads the answer of the worker into the PDF', async () => {
    const layout = { pages: [{ width: 300, height: 225 }], elements: [{ id: 'total', tag: 'p', boxes: [{ page: 1, x: 15, y: 20, width: 100, height: 15 }] }] };
    const engine = fakeEngine({ reply: { pages: 3, timings: { parse: 0.5, layout: 1.25 }, layout } });
    try {
      const pdf = await Document.html('<p>x</p>').reportLayout().render(engine);

      assert.ok(pdf instanceof Pdf);
      assert.equal(pdf.pages, 3);
      assert.deepEqual(pdf.timings, { parse: 0.5, layout: 1.25 });
      assert.equal(pdf.layout().element('total')?.boxes[0]?.bottom(), 35);
      assert.equal(parse(pdf.bytes).header['layout'], true);
    } finally {
      await engine.close();
    }
  });

  it('renders through Engine.render() and with the signal it is given', async () => {
    const engine = fakeEngine({ hang: [2] });
    try {
      assert.equal((await engine.render(Document.html('<p>x</p>'))).pages, 1);

      const controller = new AbortController();
      const reason = new Error('cancelled');
      const rendering = engine.render(Document.html('<p>x</p>'), { signal: controller.signal });
      setTimeout(() => controller.abort(reason), 50);
      await assert.rejects(rendering, (error) => error === reason);
      await assert.rejects(Document.html('<p>x</p>').render(engine, { signal: AbortSignal.abort(reason) }), (error) => error === reason);
      assert.equal((await Document.html('<p>x</p>').render(engine)).pages, 1, 'a new worker takes over');
    } finally {
      await engine.close();
    }
  });

  it('refuses a path to save to that is empty before it renders', async () => {
    const engine = fakeEngine({ knows: ['M', 'G'], reply: { signed: true } });
    try {
      const pdf = new Pdf(Buffer.from('%PDF-'), 1);
      for (const saving of [
        Document.html('<p>x</p>').save('', engine),
        Fagus.merge([pdf]).save('', engine),
        Fagus.sign(pdf, Signature.withSigner([pem], signer)).save('', engine),
      ]) {
        await assert.rejects(saving, new InvalidArgumentError('The path to save the PDF to is empty.'));
      }
      assert.equal((await report(Document.html('<p>x</p>'), engine)).n, 1, 'nothing was rendered');
    } finally {
      await engine.close();
    }
  });
});

describe('Fagus', () => {
  it('renders with the engine it is given to use, and makes one otherwise', async () => {
    const engine = fakeEngine();
    try {
      Fagus.useEngine(engine);
      assert.equal(Fagus.engine(), engine);
      const { pid } = parse((await Fagus.html('<p>x</p>').render()).bytes);
      assert.equal(parse((await Document.xhtml('<p/>').render()).bytes).pid, pid, 'the same worker');

      Fagus.useEngine(null);
      const made = Fagus.engine();
      assert.ok(made instanceof Engine);
      assert.notEqual(made, engine);
      assert.equal(Fagus.engine(), made, 'made once');
    } finally {
      Fagus.useEngine(null);
      await engine.close();
    }
  });
});
