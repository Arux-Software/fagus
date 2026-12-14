import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { after, describe, it } from 'node:test';
import { Engine } from '../src/engine.ts';
import { EngineError, RenderError, UnknownMessageError } from '../src/errors.ts';
import { VERSION } from '../src/internal/version.ts';

// The real binary, built from this repository (`cargo build --release`) or of the package's
// release. Without one these tests are skipped; the stand-in of the other tests covers the rest.
const binary = process.env['FAGUS_BINARY'];
const skip = binary === undefined || binary === '' ? 'FAGUS_BINARY is not set to a fagus binary.' : false;

describe('the binary', { skip }, () => {
  const engine = new Engine({ onWarning: () => {} });
  after(() => engine.close());

  it('greets with protocol 1 and its version', async () => {
    assert.match(await engine.version(), /^\d+\.\d+\.\d+/);
    assert.match(await engine.sandbox(), /^(on|partial|off)$/);
  });

  it('starts from a path relative to the current directory', async () => {
    const relativeEngine = new Engine({ binary: relative(process.cwd(), binary ?? ''), onWarning: () => {} });
    try {
      assert.match(await relativeEngine.version(), /^\d+\.\d+\.\d+/);
    } finally {
      await relativeEngine.close();
    }
  });

  it('is of the package release', async () => {
    assert.equal(await engine.version(), VERSION);
  });

  it('renders a document', async () => {
    const reply = await engine.exchange('R', { html: 0 }, [Buffer.from('<h1>Fagus</h1>')]);

    assert.equal(reply.kind, 'P');
    assert.equal(reply.header['pages'], 1);
    assert.deepEqual(reply.header['diagnostics'], []);
    assert.equal(Buffer.from(reply.blobs[0] ?? []).subarray(0, 5).toString(), '%PDF-');
  });

  it('asks for what the document needs, and renders while others wait', async () => {
    const asked: string[] = [];
    const documents = await Promise.all([1, 2, 3].map((n) => engine.exchange(
      'R',
      { html: 0, ask: true, askMany: true },
      [Buffer.from(`<link rel="stylesheet" href="style-${n}.css"><p class="x">${n}</p>`)],
      {
        onMessage: ({ kind, header }) => {
          if (kind === 'Q') {
            const urls = header['urls'] as string[];
            asked.push(...urls);

            return { kind: 'q', header: { found: urls.map(() => true) }, blobs: urls.map(() => Buffer.from('.x { color: red }')) };
          }
          if (kind === '?') {
            asked.push(header['url'] as string);

            return { kind: 'r', header: { found: false } };
          }

          return undefined;
        },
      },
    )));

    assert.deepEqual(asked.sort(), ['style-1.css', 'style-2.css', 'style-3.css']);
    assert.deepEqual(documents.map((reply) => reply.kind), ['P', 'P', 'P']);
  });

  it('adds a font', async () => {
    const font = readFileSync(new URL('../../tests/fonts/Inter-Regular.ttf', import.meta.url));

    assert.equal(await engine.addFont(font), 1);
    const reply = await engine.exchange('R', { html: 0 }, [Buffer.from('<p style="font-family: Inter">Fagus</p>')]);
    assert.equal(reply.kind, 'P');
  });

  it('refuses a font it cannot read, and goes on', async () => {
    await assert.rejects(engine.addFont(Buffer.from('not a font')), EngineError);
    assert.equal((await engine.exchange('R', { html: 0 }, [Buffer.from('<p>x</p>')])).kind, 'P');
  });

  it('answers a request it cannot use with E', async () => {
    const error = await engine.exchange('R', { html: 0, conformance: '9z' }, [Buffer.from('<p>x</p>')]).then(() => undefined, (error: unknown) => error);

    assert.ok(error instanceof RenderError, String(error));
    assert.match(error.message, /9z/);
  });

  it('answers a message it does not know with E without id', async () => {
    await assert.rejects(engine.exchange('Z', {}), (error) => error instanceof UnknownMessageError && error.kind === 'Z');
    assert.equal((await engine.exchange('R', { html: 0 }, [Buffer.from('<p>x</p>')])).kind, 'P');
  });

  it('takes the limits of a request over those of the engine, and goes on after one is exceeded', async () => {
    const long = Buffer.from('<p>Fagus</p>'.repeat(20_000));
    const error = await engine.exchange('R', { html: 0, timeLimit: 1 }, [long]).then(() => undefined, (error: unknown) => error);

    assert.ok(error instanceof RenderError, String(error));
    assert.deepEqual(error.diagnostics.map((diagnostic) => diagnostic.code), ['limit.time']);
    assert.equal((await engine.exchange('R', { html: 0 }, [Buffer.from('<p>x</p>')])).kind, 'P');
  });
});
