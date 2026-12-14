import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { describe, it } from 'node:test';
import { EngineError, InvalidArgumentError } from '../src/errors.ts';
import { Channel, encodeFrame, type Frame, FrameParser, MAX_FRAME } from '../src/internal/channel.ts';

/** The bytes of a frame, in one piece. */
function bytes(kind: string, header: Record<string, unknown>, blobs: Uint8Array[] = []): Buffer {
  return Buffer.concat(encodeFrame(kind, header, blobs));
}

/** A frame with the given length and the bytes after it, as a worker that is wrong might send it. */
function raw(length: number, rest: Buffer = Buffer.alloc(0)): Buffer {
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(length);

  return Buffer.concat([prefix, rest]);
}

/** A body: the type, the header's length, the header and the data. */
function body(kind: string, json: string, data = ''): Buffer {
  const header = Buffer.from(json);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(header.length);

  return Buffer.concat([Buffer.from(kind), length, header, Buffer.from(data)]);
}

function text(frame: Frame | undefined): string[] {
  return (frame?.blobs ?? []).map((blob) => Buffer.from(blob).toString());
}

describe('frames', () => {
  it('are written as the protocol says', () => {
    const frame = bytes('R', { id: 1, html: 0 }, [Buffer.from('<p>ä</p>'), Buffer.from('')]);
    const json = '{"id":1,"html":0,"blobs":[9,0]}';

    assert.equal(frame.readUInt32LE(0), 1 + 4 + json.length + 9);
    assert.equal(frame.toString('latin1', 4, 5), 'R');
    assert.equal(frame.readUInt32LE(5), json.length);
    assert.equal(frame.toString('utf8', 9, 9 + json.length), json);
    assert.equal(frame.toString('utf8', 9 + json.length), '<p>ä</p>');
  });

  it('without data have no blobs, and an empty header is an object', () => {
    assert.equal(bytes('F', {}).toString('utf8', 9), '{}');
  });

  it('are read back as they were written', () => {
    const [frame, ...rest] = new FrameParser().push(bytes('P', { id: 3, pages: 2 }, [Buffer.from('%PDF-'), Buffer.from('x')]));

    assert.equal(rest.length, 0);
    assert.equal(frame?.kind, 'P');
    assert.deepEqual(frame?.header, { id: 3, pages: 2, blobs: [5, 1] });
    assert.deepEqual(text(frame), ['%PDF-', 'x']);
  });

  it('are read however the chunks cut them', () => {
    const stream = Buffer.concat([
      bytes('H', { protocol: 1, version: '1.4.0' }),
      bytes('?', { id: 1, url: 'logo.png' }),
      bytes('P', { id: 1 }, [Buffer.from('%PDF-1.7 …'), Buffer.from('second')]),
    ]);
    // Every cut into two chunks, and the stream byte by byte.
    const cuts: Buffer[][] = [];
    for (let at = 0; at <= stream.length; at++) {
      cuts.push([stream.subarray(0, at), stream.subarray(at)]);
    }
    cuts.push([...stream].map((byte) => Buffer.from([byte])));
    for (const chunks of cuts) {
      const parser = new FrameParser();
      const frames = chunks.flatMap((chunk) => parser.push(chunk));

      assert.deepEqual(frames.map((frame) => frame.kind), ['H', '?', 'P']);
      assert.deepEqual(frames[1]?.header, { id: 1, url: 'logo.png' });
      assert.deepEqual(text(frames[2]), ['%PDF-1.7 …', 'second']);
    }
  });

  it('hand out their data without a copy where a chunk holds them', () => {
    const chunk = bytes('P', { id: 1 }, [Buffer.from('%PDF-')]);
    const [frame] = new FrameParser().push(chunk);

    assert.equal(frame?.blobs[0]?.buffer, chunk.buffer);
  });

  it('may not be longer than 1 GiB', () => {
    assert.equal(MAX_FRAME, 1024 * 1024 * 1024);
    // The length alone is refused, before the frame comes.
    assert.throws(() => new FrameParser().push(raw(MAX_FRAME + 1)), new EngineError('The worker sent a frame of 1073741825 bytes.'));
    assert.throws(() => new FrameParser().push(raw(2 ** 32 - 1)), new EngineError('The worker sent a frame of 4294967295 bytes.'));
  });

  it('may not be shorter than a type and the length of a header', () => {
    assert.throws(() => new FrameParser().push(raw(4, Buffer.from('Pxxx'))), new EngineError('The worker sent a frame of 4 bytes.'));
  });

  it('are refused when their header cannot be read', () => {
    const cases: [Buffer, string][] = [
      [body('P', '{"id":'), 'The worker sent a header that is not JSON.'],
      [body('P', '[1,2]'), 'The worker sent a header that is not an object.'],
      [body('P', 'null'), 'The worker sent a header that is not an object.'],
      [body('P', '{"blobs":[-1]}'), 'The worker sent a header whose `blobs` are not lengths.'],
      [body('P', '{"blobs":"3"}'), 'The worker sent a header whose `blobs` are not lengths.'],
      [body('P', '{"blobs":[3,4]}', 'abcdef'), 'The worker sent data blocks longer than its frame.'],
    ];
    for (const [frame, message] of cases) {
      assert.throws(() => new FrameParser().push(raw(frame.length, frame)), new EngineError(message));
    }
    const long = body('P', '{}');
    long.writeUInt32LE(100, 1);
    assert.throws(() => new FrameParser().push(raw(long.length, long)), new EngineError('The worker sent a header longer than its frame.'));
  });

  it('that are longer than the worker reads are not sent', () => {
    // Only its length is looked at before it is refused; no gigabyte needed.
    const big = { byteLength: MAX_FRAME } as Uint8Array;
    const header = `{"id":1,"blobs":[${MAX_FRAME}]}`;

    assert.throws(
      () => encodeFrame('M', { id: 1 }, [big]),
      new InvalidArgumentError(`The request is ${MAX_FRAME + 5 + header.length} bytes, more than the 1 GiB the worker reads in one message.`),
    );
  });
});

describe('channel', () => {
  it('reads the frames of the worker one after the other, and those that came before', async () => {
    const input = new PassThrough();
    const channel = new Channel(input, new PassThrough(), 5);
    const stream = Buffer.concat([bytes('H', { protocol: 1 }), bytes('K', { faces: 2 })]);
    input.write(stream.subarray(0, 10));
    const first = channel.read();
    input.write(stream.subarray(10));

    assert.equal((await first).kind, 'H');
    assert.deepEqual((await channel.read()).header, { faces: 2 });
  });

  it('fails when the worker does not answer in time, and stays failed', async () => {
    const channel = new Channel(new PassThrough(), new PassThrough(), 0.05);
    const expected = new EngineError('The fagus worker did not answer within 0.05 seconds and was stopped.');

    await assert.rejects(channel.read(), expected);
    await assert.rejects(channel.read(), expected);
    await assert.rejects(channel.write('F', {}), expected);
  });

  it('fails when the worker stops, after the frames it sent before', async () => {
    const input = new PassThrough();
    const channel = new Channel(input, new PassThrough(), 5);
    input.end(bytes('K', { faces: 1 }));

    assert.equal((await channel.read()).kind, 'K');
    await assert.rejects(channel.read(), new EngineError('The fagus worker stopped.'));
  });

  it('fails with a frame it cannot read', async () => {
    const input = new PassThrough();
    const channel = new Channel(input, new PassThrough(), 5);
    const reading = channel.read();
    input.write(raw(MAX_FRAME + 1));

    await assert.rejects(reading, new EngineError('The worker sent a frame of 1073741825 bytes.'));
  });

  it('waits until the worker has taken what it writes', async () => {
    let taken = 0;
    let release: (() => void) | undefined;
    // A worker that reads slowly: each chunk only when released.
    const output = new Writable({
      highWaterMark: 16,
      write(chunk: Buffer, _encoding, callback) {
        release = () => {
          taken += chunk.length;
          callback();
        };
      },
    });
    const channel = new Channel(new PassThrough(), output, 5);
    let written = false;
    const writing = channel.write('M', { id: 1 }, [Buffer.alloc(1000)]).then(() => {
      written = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(written, false, 'it waits while the pipe is full');

    while (!written) {
      release?.();
      await new Promise((resolve) => setImmediate(resolve));
    }
    await writing;
    assert.equal(taken, bytes('M', { id: 1 }, [Buffer.alloc(1000)]).length);
  });

  it('fails a write the worker does not take in time', async () => {
    const output = new Writable({ highWaterMark: 16, write() {} });
    const channel = new Channel(new PassThrough(), output, 0.05);

    await assert.rejects(channel.write('M', {}, [Buffer.alloc(100)]), new EngineError('The fagus worker did not answer within 0.05 seconds and was stopped.'));
  });
});
