import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { format, inspect } from 'node:util';
import { Document } from '../src/document.ts';
import { EngineError, FagusError, InvalidArgumentError, RenderError } from '../src/errors.ts';
import { Fagus } from '../src/fagus.ts';
import { VERSION } from '../src/internal/version.ts';
import { Pdf } from '../src/pdf.ts';
import { Sign } from '../src/sign.ts';
import { RevocationRequest, Signature, type Signer } from '../src/signature.ts';
import type { Question } from './fixtures/fake-worker.ts';
import { ended, fake, fakeEngine, nodeEngine, parse } from './fixtures/fake.ts';

interface Request {
  readonly header: Record<string, unknown>;
  readonly blobs: readonly { readonly length: number; readonly sha256: string }[];
}

interface Fixtures {
  readonly signs: Record<string, Request>;
  readonly timestampRequests: Record<string, { readonly digest: string; readonly request: string }>;
}

/** The requests the PHP package makes for the cases below, from `fixtures/requests.php`. */
const php = JSON.parse(readFileSync(new URL('fixtures/requests.json', import.meta.url), 'utf8')) as Fixtures;

const installHint = 'Use the binary that comes with the package (leave out the `binary` option and FAGUS_BINARY), '
  + `or point them at the binary of version ${VERSION}.`;

const signing = (name: string): string => fileURLToPath(new URL(`../../tests/signing/${name}`, import.meta.url));
const PASSWORD = 'fagus-test-only';
const pem = readFileSync(signing('rsa.pem'), 'utf8');
const bytes = (text: string): Buffer => Buffer.from(text, 'latin1');
const any = <T>(value: unknown): T => value as T;

// The same signings as in `fixtures/requests.php`, case by case.
const binary = bytes('\x00\xFF\xFE\r\n\x1A%PDF');
const signer: Signer = () => new Uint8Array();
const cases: Record<string, Sign> = {
  'with PKCS#12 data, visible': Sign.of(bytes('%PDF-1.7 signed'), Signature.fromPkcs12Data(binary, 'geheim').visibleAt({ page: 1, x: 380, y: 760, width: 180, height: 50 })),
  'with a signer and a password': Sign.of(bytes('%PDF-'), Signature.withSigner([pem], signer).timestamp(() => new Uint8Array()).reason('Rechnung'))
    .password('öffnen'),
  'with an empty password': Sign.of(bytes('%PDF-'), Signature.fromPkcs12(signing('rsa.p12'), PASSWORD)).password('ändern').password(''),
  'with a password forgotten': Sign.of(bytes('%PDF-'), Signature.fromPkcs12(signing('rsa.p12'), PASSWORD)).password('ändern').password(null),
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

/** The questions the stand-in asks: a signature, a timestamp and the revocation data of one certificate. */
const questions: readonly Question[] = [
  { kind: 'S', algorithm: 'ECDSA-P256-SHA256' },
  { kind: 'T' },
  { kind: 'V', ocspUrls: ['http://ocsp.example.com/'], crlUrls: ['http://crl.example.com/ca.crl', 'http://crl2.example.com/ca.crl'] },
];

describe('signature', () => {
  it('makes the sign requests the PHP package makes, field by field and block by block', () => {
    assert.deepEqual(Object.keys(cases), Object.keys(php.signs), 'the same cases');
    for (const [name, sign] of Object.entries(cases)) {
      const expected = php.signs[name];
      const actual = digest(sign.request(1));
      assert.equal(JSON.stringify(actual.header), JSON.stringify(expected?.header), name);
      assert.deepEqual(actual.blobs, expected?.blobs, name);
    }
  });

  it('makes the timestamp requests the PHP package makes, byte for byte', () => {
    assert.ok(Object.keys(php.timestampRequests).length >= 4);
    for (const [name, { digest, request }] of Object.entries(php.timestampRequests)) {
      const made = Signature.timestampRequest(Buffer.from(digest, 'hex'));
      assert.ok(made instanceof Uint8Array);
      assert.equal(Buffer.from(made).toString('hex'), request, name);
      assert.equal(made.byteLength, 59);
      assert.equal(made[1], made.byteLength - 2, 'the outer length');
    }
    assert.throws(() => Signature.timestampRequest(Buffer.from('kurz')), new InvalidArgumentError('A SHA-256 digest is 32 bytes long.'));
    assert.throws(() => Signature.timestampRequest(any('x'.repeat(32))), new TypeError('The digest must be a Uint8Array (or a Buffer), not string.'));
  });

  it('never changes: each method returns a changed copy', () => {
    const signature = Signature.fromPkcs12(signing('rsa.p12'), PASSWORD);
    const header = (of: Signature): string => JSON.stringify(of.header(() => 0));
    const before = header(signature);
    const changed = [
      signature.name('N'), signature.reason('R'), signature.location('L'), signature.contactInfo('C'), signature.time(new Date(0)),
      signature.certify('annotate'), signature.visibleOn('id'), signature.visibleAt({ page: 1, x: 0, y: 0, width: 1, height: 1 }),
      signature.timestamp(() => new Uint8Array()), signature.revocation(() => []), signature.archiveTimestamp(),
    ];

    for (const copy of changed) {
      assert.notEqual(copy, signature);
      assert.notEqual(header(copy), before);
    }
    assert.equal(header(signature), before);

    const sign = Sign.of(bytes('%PDF-'), signature);
    assert.notEqual(sign.password('p'), sign);
    assert.equal(sign.request(1)[0]['password'], undefined);
  });

  it('takes the certification in any case, the time in UTC to the second, and a layout box as an area', () => {
    const box = { page: 2, x: 10, y: 20, width: 30, height: 40, right: () => 40 };
    const date = new Date('2026-11-20T10:00:00.999+01:00');
    const signature = Signature.withSigner([binary], signer).certify(any('No-Changes')).time(date).visibleAt(box);
    date.setFullYear(2000);
    const header = signature.header(() => 7);

    assert.deepEqual(header, {
      certificates: [7],
      time: '2026-11-20T09:00:00Z',
      certify: 'no-changes',
      area: { page: 2, x: 10, y: 20, width: 30, height: 40 },
    });
    assert.equal(Signature.RSA_SHA256, 'RSA-SHA256');
    assert.equal(Signature.ECDSA_P256_SHA256, 'ECDSA-P256-SHA256');
  });

  it('refuses values it cannot use, as the PHP package does', () => {
    const signature = Signature.withSigner([pem], signer);
    const invalid = (make: () => unknown, message: string): void => {
      assert.throws(make, (error: unknown) => {
        assert.ok(error instanceof InvalidArgumentError, String(error));
        assert.equal(error.message, message);

        return true;
      });
    };

    invalid(() => Signature.fromPkcs12(signing('fehlt.p12'), PASSWORD), `The PKCS#12 file \`${signing('fehlt.p12')}\` cannot be read.`);
    invalid(() => Signature.fromPkcs12(signing(''), PASSWORD), `The PKCS#12 file \`${signing('')}\` cannot be read.`);
    invalid(() => Signature.fromPkcs12Data(new Uint8Array(), PASSWORD), 'The PKCS#12 data is empty.');
    invalid(() => Signature.withSigner([], signer), 'A signature needs the certificate of its signer.');
    for (const area of [
      { page: 0, x: 0, y: 0, width: 10, height: 10 },
      { page: 1, x: 0, y: 0, width: 0, height: 10 },
      { page: 1, x: 0, y: 0, width: 10, height: -1 },
    ]) {
      invalid(() => signature.visibleAt(area), 'A signature needs a page from 1 and an area that is not empty.');
    }
    invalid(() => signature.certify(any('everything')), "Unknown certification 'everything'. The certifications are 'no-changes', 'fill-forms', 'annotate'.");
    invalid(() => signature.time(new Date('no date')), 'The time of signing is an invalid Date.');
  });

  it('refuses values of the wrong type with a TypeError', () => {
    const signature = Signature.withSigner([pem], signer);
    const wrong = (make: () => unknown, message: string): void => {
      assert.throws(make, new TypeError(message));
    };

    wrong(() => Signature.fromPkcs12(signing('rsa.p12'), any(undefined)), 'The password of a PKCS#12 file must be a string, not undefined.');
    wrong(() => Signature.fromPkcs12(any(42), PASSWORD), 'The path of a PKCS#12 file must be a string, not number.');
    wrong(() => Signature.fromPkcs12Data(any('MII…'), PASSWORD), 'The PKCS#12 data must be a Uint8Array (or a Buffer), not string.');
    wrong(() => Signature.withSigner(any(pem), signer), 'The certificates must be an array, not string.');
    wrong(() => Signature.withSigner(any(binary), signer), 'The certificates must be an array, not Buffer.');
    wrong(() => Signature.withSigner([any(42)], signer), 'A certificate must be a string or a Uint8Array, not number.');
    wrong(() => Signature.withSigner([pem], any('sign')), 'withSigner() takes a function, not string.');
    wrong(() => signature.timestamp(any(null)), 'timestamp() takes a function, not null.');
    wrong(() => signature.revocation(any({})), 'revocation() takes a function, not Object.');
    wrong(() => signature.reason(any(1)), 'The reason of a signature must be a string, not number.');
    wrong(() => signature.time(any(0)), 'time() takes a Date, not number.');
    wrong(() => signature.visibleAt(any(null)), 'visibleAt() takes an area with page, x, y, width and height, not null.');
    wrong(() => signature.visibleAt({ page: 1.5, x: 0, y: 0, width: 1, height: 1 }), 'The page of a signature must be a whole number, not 1.5.');
    wrong(() => signature.visibleAt({ page: 1, x: NaN, y: 0, width: 1, height: 1 }), 'The x of a signature must be a finite number, not NaN.');
    wrong(() => signature.visibleAt(any({ page: 1, x: 0, y: 0, width: '1', height: 1 })), 'The width of a signature must be a finite number, not string.');
    wrong(() => Sign.of(any('%PDF-'), signature), 'The PDF to sign must be a Uint8Array (or a Buffer), not string.');
    wrong(() => Sign.of(bytes('%PDF-'), any({})), 'A PDF is signed with a Signature, not Object.');
    wrong(() => Sign.of(bytes('%PDF-'), signature).password(any(1)), 'The password of the PDF must be a string, not number.');
  });

  it('shows neither the key nor the passwords in inspect(), console.log() or JSON', () => {
    const p12 = readFileSync(signing('rsa.p12'));
    const signature = Signature.fromPkcs12Data(p12, 'ein-geheimes-Passwort').reason('Rechnung');
    const sign = Sign.of(bytes('%PDF-'), signature).password('das-PDF-Passwort');
    const document = Document.html('<p>x</p>').encrypt({ userPassword: 'der-Benutzer', ownerPassword: 'der-Besitzer' }).sign(signature);
    const secrets = ['ein-geheimes-Passwort', 'das-PDF-Passwort', 'der-Benutzer', 'der-Besitzer', p12.toString('hex').slice(0, 32), p12.toString('base64').slice(0, 32)];

    for (const value of [signature, sign, document, { nested: [signature, sign, document] }]) {
      const shown = [
        inspect(value, { depth: Infinity, showHidden: true }),
        inspect(value),
        format('%o %O %s %j', value, value, value, value),
        JSON.stringify(value) ?? '',
        String(value),
      ].join('\n');
      for (const secret of secrets) {
        assert.ok(!shown.includes(secret), `${secret} shows in ${shown}`);
      }
    }

    // What the signature says does show, as in PHP.
    assert.match(inspect(signature), /^Signature \{/);
    assert.match(inspect(signature), /source: 'pkcs12'/);
    assert.match(inspect(signature), /reason: 'Rechnung'/);
    assert.match(inspect(sign), /^Sign \{\s+bytes: 5,\s+password: true,\s+signature: Signature \{/);
    assert.match(inspect(Signature.withSigner([pem, binary], signer)), /source: 'signer',\s+certificates: 2,/);
  });

  it('answers the questions of the worker through its callbacks while a document renders', async () => {
    const engine = fakeEngine({ signing: questions, reply: { signed: true } });
    try {
      const asked: unknown[] = [];
      const signature = Signature.withSigner([pem], async (digest, algorithm) => {
        asked.push(['S', Buffer.from(digest).toString('hex'), algorithm]);
        await new Promise((resolve) => setTimeout(resolve, 10));

        return Buffer.from('signature');
      })
        .timestamp((digest) => {
          asked.push(['T', Buffer.from(digest).toString('hex')]);

          return bytes('token');
        })
        .revocation(async (request) => {
          assert.ok(request instanceof RevocationRequest);
          asked.push(['V', ...[request.certificate, request.issuer, request.ocspRequest].map((data) => Buffer.from(data).toString()), request.ocspUrls, request.crlUrls]);

          return [bytes('ocsp response'), bytes(''), bytes('crl')];
        });
      const pdf = await Document.html('<p>x</p>').sign(signature).render(engine);
      const report = parse(pdf.bytes);

      assert.deepEqual(asked, [
        ['S', '11'.repeat(32), 'ECDSA-P256-SHA256'],
        ['T', '22'.repeat(32)],
        ['V', 'certificate', 'issuer', 'ocsp request', ['http://ocsp.example.com/'], ['http://crl.example.com/ca.crl', 'http://crl2.example.com/ca.crl']],
      ]);
      assert.deepEqual(report.signing, [
        { kind: 's', header: { blobs: [9] }, blobs: [bytes('signature').toString('hex')] },
        { kind: 't', header: { blobs: [5] }, blobs: [bytes('token').toString('hex')] },
        { kind: 'v', header: { blobs: [13, 0, 3] }, blobs: ['ocsp response', '', 'crl'].map((text) => bytes(text).toString('hex')) },
      ]);
      assert.deepEqual(report.header['signature'], { certificates: [1], timestamp: true, revocation: true });

      // No revocation data is an answer too.
      const none = parse((await Document.html('<p>x</p>').sign(signature.revocation(() => [])).render(engine)).bytes);
      assert.deepEqual(none.signing[2], { kind: 'v', header: {}, blobs: [] });
      // A document without a signature is not asked.
      assert.deepEqual(parse((await Document.html('<p>x</p>').render(engine)).bytes).signing, []);
    } finally {
      await engine.close();
    }
  });

  it('hands the callbacks data of their own, not views into what was read', async () => {
    const engine = fakeEngine({ signing: questions, reply: { signed: true } });
    try {
      const given: Uint8Array[] = [];
      const signature = Signature.withSigner([pem], (digest) => {
        given.push(digest);

        return bytes('S');
      })
        .timestamp((digest) => {
          given.push(digest);

          return bytes('T');
        })
        .revocation((request) => {
          given.push(request.certificate, request.issuer, request.ocspRequest);

          return [];
        });
      const pdf = await Document.html('<p>x</p>').sign(signature).render(engine);

      assert.deepEqual(given.map((data) => data.byteLength), [32, 32, 11, 6, 12]);
      for (const data of [...given, pdf.bytes]) {
        assert.equal(data.byteOffset, 0);
        assert.equal(data.byteLength, data.buffer.byteLength, 'the memory holds the data and nothing else');
      }
    } finally {
      await engine.close();
    }
  });

  it('stops the worker when a callback does not answer within the timeout, and goes on', async () => {
    for (const [hanging, what] of [
      ['signer', 'a request for a signature (`Signature.withSigner()`)'],
      ['timestamp', 'a request for a timestamp (`Signature.timestamp()`)'],
      ['revocation', 'a request for revocation data (`Signature.revocation()`)'],
    ] as const) {
      const engine = fakeEngine({ signing: questions, reply: { signed: true } }, { timeout: 0.3 });
      try {
        const never = <T>(): Promise<T> => new Promise<T>(() => {});
        const works = Signature.withSigner([pem], () => bytes('S')).timestamp(() => bytes('T')).revocation(() => []);
        const { pid } = parse((await Document.html('<p>x</p>').sign(works).render(engine)).bytes);
        const signature = hanging === 'signer'
          ? Signature.withSigner([pem], never).timestamp(() => bytes('T')).revocation(() => [])
          : hanging === 'timestamp' ? works.timestamp(never) : works.revocation(never);

        const started = Date.now();
        await assert.rejects(Document.html('<p>x</p>').sign(signature).render(engine), new EngineError(
          `The callback that answers ${what} did not answer within 0.3 seconds, the engine's \`timeout\`, and the fagus worker was stopped. `
            + 'Let the callback give up sooner, with an AbortSignal for what it waits for (`AbortSignal.timeout()`), or raise `timeout`.',
        ));
        assert.ok(Date.now() - started < 5000);
        assert.ok(await ended(pid), 'the worker was stopped');
        const after = parse((await Document.html('<p>x</p>').sign(works).render(engine)).bytes);
        assert.notEqual(after.pid, pid, 'a new worker');
        assert.equal(after.n, 1);
      } finally {
        await engine.close();
      }
    }
  });

  it('answers the same questions while it signs a finished PDF', async () => {
    const engine = fakeEngine({ knows: ['G'], signing: questions, reply: { signed: true } });
    try {
      const signature = Signature.withSigner([pem], () => bytes('S'))
        .timestamp(async () => bytes('T'))
        .revocation(() => new Set([bytes('V')]));
      const sign = Fagus.sign(new Pdf(bytes('%PDF-stored'), 1), signature).password('öffnen');
      const report = parse((await engine.sign(sign)).bytes);
      const [expected, blobs] = sign.request(1);

      assert.equal(report.kind, 'G');
      assert.deepEqual(report.header, { ...expected, ...report.limits, blobs: blobs.map((blob) => blob.byteLength) });
      assert.deepEqual(report.signing.map(({ kind, blobs }) => [kind, blobs.map((blob) => Buffer.from(blob, 'hex').toString())]), [['s', ['S']], ['t', ['T']], ['v', ['V']]]);
    } finally {
      await engine.close();
    }
  });

  it('ends the request with the error of a callback, and a new worker takes over, as in PHP', async () => {
    for (const [request, settings] of [
      [(signature: Signature) => Document.html('<p>x</p>').sign(signature), {}],
      [(signature: Signature) => Fagus.sign(bytes('%PDF-'), signature), { knows: ['G'] }],
    ] as const) {
      const engine = fakeEngine({ ...settings, signing: questions, reply: { signed: true } });
      try {
        const failed = new Error('Der Schlüsseldienst antwortet nicht.');
        const works = Signature.withSigner([pem], () => bytes('S')).timestamp(() => bytes('T')).revocation(() => []);
        let { pid } = parse((await request(works).render(engine)).bytes);
        for (const signature of [
          works.revocation(() => {
            throw failed;
          }),
          Signature.withSigner([pem], () => Promise.reject(failed)),
          works.timestamp(async () => {
            throw failed;
          }),
        ]) {
          assert.equal(await failure(request(signature).render(engine)), failed);
          const after = parse((await request(works).render(engine)).bytes);
          assert.notEqual(after.pid, pid, 'a new worker');
          pid = after.pid;
        }
      } finally {
        await engine.close();
      }
    }
  });

  it('ends the request when a callback answers with something else than data, or is missing', async () => {
    const engine = fakeEngine({ signing: questions, reply: { signed: true } });
    try {
      const works = Signature.withSigner([pem], () => bytes('S')).timestamp(() => bytes('T')).revocation(() => []);
      for (const [signature, error] of [
        [Signature.withSigner([pem], () => any('signature')), new TypeError('The callback of withSigner() must return the signature as a Uint8Array, string returned.')],
        [works.timestamp(() => any(null)), new TypeError('The callback of timestamp() must return the answer of the authority as a Uint8Array, null returned.')],
        [works.revocation(() => any(bytes('V'))), new TypeError('The callback of revocation() must return the revocation data as a Uint8Array, number returned.')],
        [works.revocation(() => any('V')), new TypeError('The callback of revocation() must return the revocation data as an array of Uint8Arrays, string returned.')],
        [works.revocation(() => any([bytes('V'), 'W'])), new TypeError('The callback of revocation() must return the revocation data as a Uint8Array, string returned.')],
        [Signature.fromPkcs12(signing('rsa.p12'), PASSWORD), new InvalidArgumentError('This signature has no signer callback.')],
        [Signature.withSigner([pem], () => bytes('S')), new InvalidArgumentError('This signature has no timestamp callback.')],
        [Signature.withSigner([pem], () => bytes('S')).timestamp(() => bytes('T')), new InvalidArgumentError('This signature has no revocation callback.')],
      ] as const) {
        await assert.rejects(Document.html('<p>x</p>').sign(signature).render(engine), error);
      }
      assert.equal((await Document.html('<p>x</p>').sign(works).render(engine)).pages, 1, 'a new worker takes over');
    } finally {
      await engine.close();
    }
  });

  it('refuses a PDF that the worker does not say is signed', async () => {
    // The stand-in, like a binary older than signatures, answers without `signed`.
    const engine = fakeEngine({ knows: ['G'] });
    const message = 'The fagus binary cannot sign PDFs and wrote the PDF without a signature. Install the binary of the same release.';
    const signature = Signature.fromPkcs12(signing('rsa.p12'), PASSWORD);
    try {
      for (const signing of [Document.html('<p>x</p>').sign(signature), Fagus.sign(bytes('%PDF-'), signature)]) {
        await assert.rejects(signing.render(engine), (error) => error instanceof EngineError && error.message === message);
      }
    } finally {
      await engine.close();
    }
    const unsigned = fakeEngine({ knows: ['G'], reply: { signed: false } });
    try {
      await assert.rejects(Fagus.sign(bytes('%PDF-'), signature).render(unsigned), (error) => error instanceof EngineError && error.message === message);
    } finally {
      await unsigned.close();
    }
  });

  it('refuses a binary older than signing finished PDFs before it sends anything, and the worker goes on', async () => {
    const binary = fake({ version: '1.3.0', knows: ['G'] });
    const engine = nodeEngine(binary, { onWarning: () => {} });
    const signature = Signature.withSigner([pem], signer);
    try {
      const { pid } = parse((await Fagus.html('<p>x</p>').render(engine)).bytes);
      const error = await failure(Fagus.sign(bytes('%PDF-'), signature).render(engine));
      assert.ok(error instanceof EngineError, String(error));
      assert.equal(error.message, `The fagus binary \`${binary}\` (version 1.3.0) cannot sign finished PDFs, which needs version 1.4.0 or later. ${installHint}`);
      const after = parse((await Fagus.html('<p>x</p>').render(engine)).bytes);
      assert.deepEqual([after.pid, after.n], [pid, 2], 'nothing was sent');
    } finally {
      await engine.close();
    }

    // A binary that claims the package's release, but answers G as a message it does not know.
    const claims = fake();
    const same = nodeEngine(claims);
    try {
      const { pid } = parse((await Fagus.html('<p>x</p>').render(same)).bytes);
      const error = await failure(same.sign(Fagus.sign(bytes('%PDF-'), signature)));
      assert.ok(error instanceof EngineError, String(error));
      assert.equal(error.message, `The fagus binary \`${claims}\` (version ${VERSION}) cannot sign finished PDFs, which needs version 1.4.0 or later. ${installHint}`);
      const after = parse((await Fagus.html('<p>x</p>').render(same)).bytes);
      assert.deepEqual([after.pid, after.n], [pid, 2], 'the same worker');
    } finally {
      await same.close();
    }
  });

  it('rejects with the message of a signing that failed, and sends visibleOn() for the engine to refuse', async () => {
    const engine = fakeEngine({ knows: ['G'], fail: [1], reply: { signed: true } });
    try {
      const sign = Fagus.sign(bytes('%PDF-'), Signature.fromPkcs12(signing('rsa.p12'), PASSWORD).visibleOn('signatur'));
      const error = await failure(sign.render(engine));
      assert.ok(error instanceof RenderError, String(error));
      assert.equal(error.message, 'the document is broken');
      assert.equal((parse((await sign.render(engine)).bytes).header['signature'] as Record<string, unknown>)['element'], 'signatur');
    } finally {
      await engine.close();
    }
  });

  it('reads the file to sign when it is given, and saves the signed PDF', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'fagus-sign-'));
    const engine = fakeEngine({ knows: ['G'], reply: { signed: true } });
    try {
      const stored = join(directory, 'stored.pdf');
      writeFileSync(stored, '%PDF-stored');
      const signature = Signature.fromPkcs12(signing('rsa.p12'), PASSWORD);
      const sign = Fagus.signFile(stored, signature);
      rmSync(stored);
      assert.deepEqual(sign.request(1)[1][0], bytes('%PDF-stored'), 'read when it was given');
      assert.ok(Sign.file(signing('rsa.p12'), signature) instanceof Sign);

      const missing = join(directory, 'fehlt.pdf');
      assert.throws(() => Fagus.signFile(missing, signature), (error: unknown) => {
        assert.ok(error instanceof FagusError, String(error));
        assert.equal(error.message, `The PDF file \`${missing}\` could not be read.`);

        return true;
      });

      const target = join(directory, 'signed.pdf');
      const pdf = await sign.save(target, engine);
      assert.deepEqual(readFileSync(target), Buffer.from(pdf.bytes));
      assert.equal(parse(pdf.bytes).kind, 'G');
    } finally {
      await engine.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
