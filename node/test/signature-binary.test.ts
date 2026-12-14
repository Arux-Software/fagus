import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { constants, createPrivateKey, privateEncrypt, randomBytes, X509Certificate, type KeyObject } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Document } from '../src/document.ts';
import { Engine } from '../src/engine.ts';
import { RenderError } from '../src/errors.ts';
import { Fagus } from '../src/fagus.ts';
import { Sign } from '../src/sign.ts';
import { Signature, type RevocationRequest, type Signer, type Timestamper } from '../src/signature.ts';

// The real binary, built from this repository (`cargo build --release`) or of the package's
// release. Without one these tests are skipped; the stand-in of `signature.test.ts` covers the
// protocol. Signatures are checked with OpenSSL through tests/signing/verify.py where Python and
// OpenSSL are there, as the PHP package's tests check them; OpenSSL is also the time-stamping
// authority and the OCSP responder of the tests of timestamps and validation data.
const binary = process.env['FAGUS_BINARY'];
const skip = binary === undefined || binary === '' ? 'FAGUS_BINARY is not set to a fagus binary.' : false;

const run = promisify(execFile);
const available = (command: string, ...args: string[]): boolean => spawnSync(command, args).status === 0;
const openssl = available('openssl', 'version');
const python = available('python3', '--version');
const withoutOpenssl = openssl ? false : 'OpenSSL is the time-stamping authority and OCSP responder of this test.';

const repository = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const signing = (name: string): string => repository(`tests/signing/${name}`);
const PASSWORD = 'fagus-test-only';

/** The bytes of a PDF as Latin-1 text, so that a byte is a character. */
function text(pdf: Uint8Array): string {
  return Buffer.from(pdf).toString('latin1');
}

/** The error a promise rejects with. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => assert.fail('It did not fail.'), (error: unknown) => error);
}

/**
 * Checks that the byte range of the last signature covers the file but the signature, and the
 * signature with OpenSSL through tests/signing/verify.py, where Python and OpenSSL are there.
 */
function assertVerifies(pdf: Uint8Array): void {
  const ranges = [...text(pdf).matchAll(/\/ByteRange\[0 +(\d+) +(\d+) +(\d+)\]/g)];
  const last = ranges.at(-1);
  assert.ok(last !== undefined, 'a signature');
  const [b, c, d] = [Number(last[1]), Number(last[2]), Number(last[3])];
  assert.equal(c + d, pdf.byteLength, 'the byte range covers the file');
  assert.match(text(pdf.subarray(0, b)), /\/Contents$/);
  if (!python || !openssl) {
    return;
  }
  const directory = mkdtempSync(join(tmpdir(), 'fagus-signed-'));
  try {
    const file = join(directory, 'signed.pdf');
    writeFileSync(file, pdf);
    const result = spawnSync('python3', [signing('verify.py'), file], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.equal(result.stdout.trim(), 'ok');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Signs a SHA-256 digest with an RSA key as PKCS#1 v1.5 does, without hashing it again. */
function rsa(key: KeyObject): Signer {
  // The DigestInfo of SHA-256, which PKCS#1 v1.5 signs.
  const prefix = Buffer.from('3031300d060960864801650304020105000420', 'hex');

  return (digest) => privateEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, Buffer.concat([prefix, digest]));
}

/**
 * Signs a SHA-256 digest with ECDSA on P-256, without hashing it again, as a key management
 * service does: Node's crypto hashes what it signs. Returns r and s, 32 bytes each, or the DER
 * signature.
 */
function ecdsa(key: KeyObject, der = false): Signer {
  const p = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
  const n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
  const g: Point = [0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n, 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n];
  type Point = readonly [bigint, bigint] | null;
  const mod = (x: bigint, m: bigint): bigint => ((x % m) + m) % m;
  const pow = (base: bigint, exponent: bigint, m: bigint): bigint => {
    let result = 1n;
    for (let b = mod(base, m), e = exponent; e > 0n; e >>= 1n, b = (b * b) % m) {
      if (e & 1n) {
        result = (result * b) % m;
      }
    }

    return result;
  };
  const inverse = (x: bigint, m: bigint): bigint => pow(x, m - 2n, m);
  const add = (a: Point, b: Point): Point => {
    if (a === null || b === null) {
      return a ?? b;
    }
    if (a[0] === b[0] && mod(a[1] + b[1], p) === 0n) {
      return null;
    }
    const slope = a[0] === b[0] ? mod((3n * a[0] * a[0] - 3n) * inverse(2n * a[1], p), p) : mod((b[1] - a[1]) * inverse(b[0] - a[0], p), p);
    const x = mod(slope * slope - a[0] - b[0], p);

    return [x, mod(slope * (a[0] - x) - a[1], p)];
  };
  const times = (k: bigint, point: Point): Point => {
    let result: Point = null;
    for (let addend = point, e = k; e > 0n; e >>= 1n, addend = add(addend, addend)) {
      if (e & 1n) {
        result = add(result, addend);
      }
    }

    return result;
  };
  const integer = (data: Uint8Array): bigint => BigInt(`0x${Buffer.from(data).toString('hex') || '0'}`);
  const bytes = (value: bigint): Buffer => Buffer.from(value.toString(16).padStart(64, '0'), 'hex');
  const d = integer(Buffer.from(String(key.export({ format: 'jwk' }).d), 'base64url'));

  return (digest) => {
    for (;;) {
      const k = mod(integer(randomBytes(32)), n);
      const point = times(k, g);
      const r = point === null ? 0n : mod(point[0], n);
      const s = mod(inverse(k, n) * (integer(digest) + r * d), n);
      if (r === 0n || s === 0n) {
        continue;
      }
      if (!der) {
        return Buffer.concat([bytes(r), bytes(s)]);
      }
      const asn1 = (value: bigint): Buffer => {
        const raw = bytes(value).subarray(bytes(value).findIndex((byte) => byte !== 0));
        const body = (raw[0] ?? 0) & 0x80 ? Buffer.concat([Buffer.from([0]), raw]) : raw;

        return Buffer.concat([Buffer.from([0x02, body.length]), body]);
      };
      const sequence = Buffer.concat([asn1(r), asn1(s)]);

      return Buffer.concat([Buffer.from([0x30, sequence.length]), sequence]);
    }
  };
}

/** A time-stamping authority of OpenSSL with the test key, in `directory`. */
function authority(directory: string): Timestamper {
  // OpenSSL's configuration takes backslashes as escapes.
  const slashes = (path: string): string => path.replaceAll('\\', '/');
  writeFileSync(join(directory, 'serial'), '01\n');
  writeFileSync(join(directory, 'tsa.cnf'), [
    '[tsa]', 'default_tsa = test', '[test]', `serial = ${slashes(join(directory, 'serial'))}`,
    `signer_cert = ${slashes(signing('tsa.pem'))}`, `signer_key = ${slashes(signing('tsa.key'))}`,
    'signer_digest = sha256', 'default_policy = 1.2.3.4', 'digests = sha256', 'ess_cert_id_alg = sha256', '',
  ].join('\n'));

  return async (digest) => {
    writeFileSync(join(directory, 'request.tsq'), Signature.timestampRequest(digest));
    await run('openssl', ['ts', '-reply', '-config', join(directory, 'tsa.cnf'), '-queryfile', join(directory, 'request.tsq'), '-out', join(directory, 'response.tsr')]);

    return readFileSync(join(directory, 'response.tsr'));
  };
}

describe('documents signed by the binary', { skip }, () => {
  const engine = new Engine({ fontDirectories: [repository('tests/fonts')], onWarning: () => {} });
  after(() => engine.close());

  const document = (): Document => Document.html('<title>Rechnung</title><p>Rechnung 2026-0042</p>').created(new Date('2026-11-19T09:30:00Z'));
  const pkcs12 = (name = 'rsa.p12'): Signature => Signature.fromPkcs12(signing(name), PASSWORD);

  it('signs with PKCS#12 files, RSA and ECDSA, and the same bytes again', async () => {
    const signature = pkcs12().reason('Rechnung').location('Berlin').contactInfo('rechnung@example.com').name('Rechnungsstelle');
    const pdf = (await document().sign(signature).render(engine)).bytes;

    assertVerifies(pdf);
    assert.ok(text(pdf).includes('/M(D:20261119093000Z)/Name(Rechnungsstelle)/Reason(Rechnung)/Location(Berlin)/ContactInfo(rechnung@example.com)'));
    assert.deepEqual((await document().sign(signature).render(engine)).bytes, pdf, 'the same bytes again');

    assertVerifies((await document().sign(pkcs12('ecdsa.p12')).pdfA('3b').render(engine)).bytes);
    assertVerifies((await document().sign(pkcs12('rsa-legacy.p12')).render(engine)).bytes);
  });

  it('signs with the bytes of a PKCS#12 file, and says when the password is wrong', async () => {
    const data = readFileSync(signing('rsa.p12'));
    const fromData = (await document().sign(Signature.fromPkcs12Data(data, PASSWORD)).render(engine)).bytes;
    assert.deepEqual(fromData, (await document().sign(pkcs12()).render(engine)).bytes);
    assertVerifies(fromData);

    const error = await failure(document().sign(Signature.fromPkcs12Data(data, 'falsch')).render(engine));
    assert.ok(error instanceof RenderError, String(error));
    assert.match(error.message, /the PKCS#12 file cannot be read/);
  });

  it('takes the time of signing', async () => {
    const pdf = await document().sign(pkcs12().time(new Date('2026-11-20T10:00:00+01:00'))).render(engine);

    assert.ok(text(pdf.bytes).includes('/M(D:20261120090000Z)'));
  });

  it('asks a signer outside for an RSA signature, as the key in the PKCS#12 file signs', async () => {
    const asked: unknown[] = [];
    const sign = rsa(createPrivateKey(readFileSync(signing('rsa.key'))));
    const signature = Signature.withSigner([readFileSync(signing('rsa.pem'), 'utf8'), readFileSync(signing('ca.pem'))], async (digest, algorithm) => {
      asked.push([digest.byteLength, algorithm]);
      await new Promise((resolve) => setTimeout(resolve, 5));

      return sign(digest, algorithm);
    });
    const pdf = (await document().sign(signature).render(engine)).bytes;

    assert.deepEqual(asked, [[32, Signature.RSA_SHA256]]);
    assertVerifies(pdf);
    // RSA signatures are deterministic: the same key in the PKCS#12 file signs alike.
    assert.deepEqual(pdf, (await document().sign(pkcs12()).render(engine)).bytes);
  });

  it('asks a signer outside for an ECDSA signature, as r and s or DER', async () => {
    const key = createPrivateKey(readFileSync(signing('ecdsa.key')));
    for (const der of [false, true]) {
      const asked: string[] = [];
      const sign = ecdsa(key, der);
      const signature = Signature.withSigner([readFileSync(signing('ecdsa.pem')), readFileSync(signing('ca.pem'))], (digest, algorithm) => {
        asked.push(algorithm);

        return sign(digest, algorithm);
      });
      assertVerifies((await document().sign(signature).render(engine)).bytes);
      assert.deepEqual(asked, [Signature.ECDSA_P256_SHA256]);
    }
  });

  it('reports a signature that does not match, and ends the render with the error of a callback', async () => {
    const wrong = Signature.withSigner([readFileSync(signing('rsa.pem'))], () => new Uint8Array(256));
    const error = await failure(document().sign(wrong).render(engine));
    assert.ok(error instanceof RenderError, String(error));
    assert.match(error.message, /does not match the certificate/);

    const failed = new Error('Der Schlüsseldienst antwortet nicht.');
    const throwing = Signature.withSigner([readFileSync(signing('rsa.pem'))], () => {
      throw failed;
    });
    assert.equal(await failure(document().sign(throwing).render(engine)), failed);
    // The engine starts a new worker for the next document.
    assert.equal((await document().render(engine)).pages, 1);
  });

  it('signs visibly, in the box of an element or in an area', async () => {
    const contract = Document.html('<title>Vertrag</title><p>Vertrag</p><div id="signature" style="width: 200px">Unterschrieben</div>')
      .created(new Date('2026-11-19T09:30:00Z'));
    const signature = pkcs12();

    const onElement = (await contract.sign(signature.visibleOn('signature')).render(engine)).bytes;
    assertVerifies(onElement);
    assert.ok(text(onElement).includes('/FT/Sig'));
    assert.ok(!text(onElement).includes('/Rect[0 0 0 0]'));

    const inArea = (await contract.sign(signature.visibleAt({ page: 1, x: 100, y: 200, width: 150, height: 50 })).render(engine)).bytes;
    assertVerifies(inArea);
    assert.ok(!text(inArea).includes('/Rect[0 0 0 0]'));
    assert.ok(text((await contract.sign(signature).render(engine)).bytes).includes('/Rect[0 0 0 0]'), 'invisible without either');

    const error = await failure(contract.sign(signature.visibleOn('fehlt')).render(engine));
    assert.ok(error instanceof RenderError, String(error));
    assert.match(error.message, /no element with the id `fehlt`/);
  });

  it('certifies', async () => {
    const pdf = text((await document().sign(pkcs12().certify('fill-forms')).render(engine)).bytes);

    assertVerifies(Buffer.from(pdf, 'latin1'));
    assert.ok(pdf.includes('/TransformMethod/DocMDP/TransformParams<</Type/TransformParams/P 2/V/1.2>>'));
    assert.match(pdf, /\/Perms<<\/DocMDP \d+ 0 R>>/);
  });

  it('signs encrypted PDFs', async () => {
    const pdf = await document().encrypt({ userPassword: 'benutzer' }).sign(pkcs12().reason('Gehaltsabrechnung')).render(engine);

    assert.ok(text(pdf.bytes).includes('/Encrypt'));
    assert.ok(!text(pdf.bytes).includes('Gehaltsabrechnung'));
    assertVerifies(pdf.bytes);
  });

  it('timestamps signatures through a callback', { skip: withoutOpenssl }, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'fagus-tsa-'));
    try {
      const timestamper = authority(directory);
      const digests: Uint8Array[] = [];
      const pdf = await document().sign(pkcs12().timestamp((digest) => {
        digests.push(digest);

        return timestamper(digest);
      })).render(engine);

      assert.equal(digests.length, 1);
      assert.equal(digests[0]?.byteLength, 32);
      assertVerifies(pdf.bytes);
      assert.ok(text(pdf.bytes).includes('/Contents<3082'), 'a signature');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('adds validation data and archive timestamps through callbacks', { skip: withoutOpenssl }, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'fagus-ltv-'));
    try {
      const requests: RevocationRequest[] = [];
      const signature = pkcs12()
        .timestamp(authority(directory))
        .revocation(async (request) => {
          requests.push(request);
          const serial = new X509Certificate(request.certificate).serialNumber.toUpperCase();
          writeFileSync(join(directory, 'index.txt'), `V\t991231235959Z\t\t${serial}\tunknown\t/CN=test\n`);
          writeFileSync(join(directory, 'request.der'), request.ocspRequest);
          await run('openssl', [
            'ocsp', '-index', join(directory, 'index.txt'), '-CA', signing('ca.pem'), '-rsigner', signing('ca.pem'), '-rkey', signing('ca.key'),
            '-reqin', join(directory, 'request.der'), '-respout', join(directory, 'response.der'), '-ndays', '36500',
          ]);

          return [readFileSync(join(directory, 'response.der'))];
        })
        .archiveTimestamp();
      const pdf = text((await document().sign(signature).render(engine)).bytes);

      // The signer's and the time-stamping authority's certificates, each issued by the test CA.
      assert.equal(requests.length, 2);
      assert.deepEqual(requests.map((request) => new X509Certificate(request.issuer).subject), [
        'O=Fagus tests\nCN=Fagus Test CA (test only)',
        'O=Fagus tests\nCN=Fagus Test CA (test only)',
      ]);
      assert.deepEqual(requests[0]?.ocspUrls, []);
      assert.deepEqual(requests[0]?.crlUrls, []);
      assert.equal(requests[0]?.ocspRequest[0], 0x30);
      assert.match(pdf, /\/DSS \d+ 0 R/);
      assert.ok(pdf.includes('/Type/DocTimeStamp/Filter/Adobe.PPKLite/SubFilter/ETSI.RFC3161'));
      assert.equal([...pdf.matchAll(/\/ByteRange\[/g)].length, 2);
      // The archive timestamp is the last signature, over the whole file: a timestamp token of
      // the authority whose imprint is the digest of the byte range.
      const range = [...pdf.matchAll(/\/ByteRange\[0 +(\d+) +(\d+) +(\d+)\]/g)].at(-1)?.slice(1).map(Number) ?? [];
      const [b = 0, c = 0, d = 0] = range;
      assert.equal(c + d, pdf.length);
      const token = Buffer.from(pdf.slice(b + 1, c - 1), 'hex');
      const length = (token[1] ?? 0) & 0x80 ? 2 + ((token[1] ?? 0) & 0x7f) + token.readUIntBE(2, (token[1] ?? 0) & 0x7f) : 2 + (token[1] ?? 0);
      writeFileSync(join(directory, 'token.der'), token.subarray(0, length));
      writeFileSync(join(directory, 'data'), Buffer.from(pdf.slice(0, b) + pdf.slice(c, c + d), 'latin1'));
      await run('openssl', [
        'ts', '-verify', '-token_in', '-in', join(directory, 'token.der'), '-data', join(directory, 'data'),
        '-CAfile', signing('ca.pem'), '-untrusted', signing('tsa.pem'),
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('finished PDFs signed by the binary', { skip }, () => {
  const engine = new Engine({ fontDirectories: [repository('tests/fonts')], onWarning: () => {} });
  after(() => engine.close());

  const invoice = (): Document => Document.html('<title>Rechnung</title><p>Rechnung 2026-0042</p>').created(new Date('2026-11-29T12:00:00Z'));
  const pkcs12 = (name = 'rsa.p12'): Signature => Signature.fromPkcs12(signing(name), PASSWORD);
  const startsWith = (pdf: Uint8Array, start: Uint8Array): boolean => Buffer.from(pdf.subarray(0, start.byteLength)).equals(start);

  it('signs a stored PDF as it is', async () => {
    const stored = (await invoice().render(engine)).bytes;

    const signed = await Fagus.sign(stored, pkcs12().reason('Rechnung')).render(engine);

    assert.ok(startsWith(signed.bytes, stored));
    assert.equal(signed.pages, 1);
    assert.ok('pdf' in signed.timings);
    assertVerifies(signed.bytes);
  });

  it('signs a rendered PDF, and a file again beside its signature', async () => {
    const once = await Sign.of(await invoice().render(engine), pkcs12()).render(engine);
    const directory = mkdtempSync(join(tmpdir(), 'fagus-stored-'));
    try {
      const file = join(directory, 'stored.pdf');
      writeFileSync(file, once.bytes);
      const twice = (await Fagus.signFile(file, pkcs12('ecdsa.p12')).render(engine)).bytes;

      assert.ok(startsWith(twice, once.bytes));
      assert.equal([...text(twice).matchAll(/\/ByteRange\[/g)].length, 2);
      assertVerifies(twice);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('answers the questions of a signer of its own and a timestamp authority, visible in an area', { skip: withoutOpenssl }, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'fagus-tsa-'));
    try {
      const asked: unknown[] = [];
      const sign = rsa(createPrivateKey(readFileSync(signing('rsa.key'))));
      const signature = Signature.withSigner([readFileSync(signing('rsa.pem')), readFileSync(signing('ca.pem'), 'utf8')], (digest, algorithm) => {
        asked.push([digest.byteLength, algorithm]);

        return sign(digest, algorithm);
      }).timestamp(authority(directory));
      const stored = (await invoice().render(engine)).bytes;

      const signed = (await engine.sign(Fagus.sign(stored, signature.visibleAt({ page: 1, x: 20, y: 20, width: 120, height: 40 })))).bytes;

      assert.deepEqual(asked, [[32, Signature.RSA_SHA256]]);
      assert.ok(startsWith(signed, stored));
      assertVerifies(signed);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('signs an encrypted PDF with one of its passwords', async () => {
    const stored = (await invoice().encrypt({ userPassword: 'öffnen', ownerPassword: 'ändern' }).render(engine)).bytes;

    const error = await failure(Fagus.sign(stored, pkcs12()).render(engine));
    assert.ok(error instanceof RenderError, String(error));
    assert.match(error.message, /password was not given/);

    for (const password of ['öffnen', 'ändern']) {
      const signed = await Fagus.sign(stored, pkcs12()).password(password).render(engine);
      assert.ok(startsWith(signed.bytes, stored));
      assertVerifies(signed.bytes);
    }
  });

  it('says why it cannot sign', async () => {
    const stored = (await invoice().render(engine)).bytes;
    const certified = (await Fagus.sign(stored, pkcs12().certify('no-changes')).render(engine)).bytes;
    for (const [sign, why] of [
      [Fagus.sign(stored, pkcs12().visibleOn('signatur')), '`area`'],
      [Fagus.sign(stored, pkcs12().visibleAt({ page: 2, x: 20, y: 20, width: 120, height: 40 })), 'not on a page'],
      [Fagus.sign(certified, pkcs12()), 'allow no changes'],
      [Fagus.sign(Buffer.from('kein PDF'), pkcs12()), 'cross-reference'],
    ] as const) {
      const error = await failure(sign.render(engine));
      assert.ok(error instanceof RenderError, `${why}: ${String(error)}`);
      assert.ok(error.message.includes(why), error.message);
    }
    // The engine goes on.
    assert.equal((await Fagus.sign(stored, pkcs12()).render(engine)).pages, 1);
  });
});
