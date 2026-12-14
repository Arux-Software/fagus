/**
 * A stand-in for `fagus worker`: it greets with the protocol and version it is given, answers
 * every document with a PDF that names its process, how many documents it has rendered, the
 * limits of the request, the answers to its questions, the fonts it was given and its arguments,
 * and reports the memory it is given. It asks for the resources it is told to ask for: those of
 * `askMany` at once with `Q` when the request allows it (else one by one, as a binary older than
 * `askMany` does), then those of `ask` one by one, and asks a request with a signature what
 * `signing` says. It answers merge (`M`) and sign (`G`) requests as documents when it is told it
 * knows them, else as a binary older than them. It reads frames on its own rather than with the
 * package's parser, so that the two check each other.
 *
 * It runs through a small module that `fake()` in `fake.ts` writes for each set of settings, as
 * `node fake-1.mjs worker …`: that works on Windows too, where a script cannot be run by its path.
 */

export interface Settings {
  readonly protocol?: number;
  readonly version?: string;
  readonly sandbox?: string;
  /**
   * The fields of the answers (`rss`, `maxRss`) and their values in bytes, one per document of a
   * process, the last one repeated.
   */
  readonly memory?: Readonly<Record<string, readonly number[]>>;
  /** The URLs it asks for with `?` for each document that allows it. */
  readonly ask?: readonly string[];
  /**
   * The URLs it asks for first, at once with `Q` for each document that says `askMany`, else one by
   * one with `?`.
   */
  readonly askMany?: readonly string[];
  /**
   * Fields its answers have besides `id`, `pages`, `diagnostics` and `timings`, or in their place,
   * as `encrypted` or `layout`. Without them it answers as a binary older than encryption, forms
   * and signatures.
   */
  readonly reply?: Readonly<Record<string, unknown>>;
  /** The documents of a process it never answers. */
  readonly hang?: readonly number[];
  /** The documents of a process it answers with an `E` with diagnostics. */
  readonly fail?: readonly number[];
  /** The document at which it writes `message` to its error output and exits with `code`. */
  readonly crash?: { readonly at: number; readonly code: number; readonly message: string };
  /** Whether it writes its frames in pieces of a few bytes, with pauses between. */
  readonly split?: boolean;
  /** Whether it greets with a frame longer than 1 GiB. */
  readonly oversized?: boolean;
  /** Whether it greets at all. */
  readonly greet?: boolean;
  /**
   * The requests besides `R` that it answers as documents, as `M` and `G`; it answers the others
   * with an `E` without `id`, as a binary older than them.
   */
  readonly knows?: readonly string[];
  /**
   * What it asks, in this order, while it answers a request with a `signature`: `S` with the
   * algorithm and a digest of 32 bytes of 0x11, `T` with a digest of 32 bytes of 0x22, `V` with
   * the URLs and three data blocks (`certificate`, `issuer`, `ocsp request`). The answers are in
   * the report.
   */
  readonly signing?: readonly Question[];
}

export type Question =
  | { readonly kind: 'S'; readonly algorithm: string }
  | { readonly kind: 'T' }
  | { readonly kind: 'V'; readonly ocspUrls: readonly string[]; readonly crlUrls: readonly string[] };

/** An answer to a question of `signing`, as the report has it: the data blocks as hexadecimal. */
export interface Answer {
  readonly kind: string;
  readonly header: Record<string, unknown>;
  readonly blobs: readonly string[];
}

interface Frame {
  kind: string;
  header: Record<string, unknown>;
  blobs: Buffer[];
}

export async function serve(settings: Settings): Promise<void> {
  const input = frames();
  if (settings.oversized === true) {
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32LE(2 ** 30 + 1);
    process.stdout.write(prefix);
  } else if (settings.greet !== false) {
    await write(settings, 'H', { protocol: settings.protocol ?? 1, version: settings.version ?? '0.0.0', sandbox: settings.sandbox ?? 'off' });
  }
  let documents = 0;
  const fonts: string[] = [];
  for (let frame = await input.next(); frame !== undefined; frame = await input.next()) {
    const { kind, header, blobs } = frame;
    if (kind === 'R' || settings.knows?.includes(kind) === true) {
      documents++;
      const id = header['id'] ?? 0;
      if (settings.crash?.at === documents) {
        const { code, message } = settings.crash;
        process.stderr.write(message, () => process.exit(code));

        return;
      }
      if (settings.hang?.includes(documents) === true) {
        continue;
      }
      if (settings.fail?.includes(documents) === true) {
        await write(settings, 'E', {
          id,
          message: 'the document is broken',
          diagnostics: [{ severity: 'error', code: 'fake.broken', message: 'broken', source: '<fake>', line: 1, column: 2 }],
        });
        continue;
      }
      const answers: Record<string, string | null> = {};
      const many = header['ask'] === true ? (settings.askMany ?? []) : [];
      if (header['askMany'] === true && many.length > 0) {
        await write(settings, 'Q', { id, urls: many });
        const answer = await input.next();
        if (answer?.kind !== 'q') {
          process.stderr.write(`expected q, got ${answer?.kind ?? 'nothing'}`, () => process.exit(2));

          return;
        }
        const found = Array.isArray(answer.header['found']) ? answer.header['found'] : [];
        const blobs = [...answer.blobs];
        for (const [index, url] of many.entries()) {
          answers[url] = found[index] === true ? (blobs.shift()?.toString() ?? null) : null;
        }
      }
      const single = header['askMany'] === true ? [] : many;
      for (const url of header['ask'] === true ? [...single, ...(settings.ask ?? [])] : []) {
        await write(settings, '?', { id, url });
        const answer = await input.next();
        if (answer?.kind !== 'r') {
          // Another request in between: the caller broke the order of the protocol.
          process.stderr.write(`expected r, got ${answer?.kind ?? 'nothing'}`, () => process.exit(2));

          return;
        }
        answers[url] = answer.header['found'] === true ? (answer.blobs[0]?.toString() ?? '') : null;
      }
      const signing: Answer[] = [];
      for (const question of header['signature'] === undefined ? [] : (settings.signing ?? [])) {
        if (question.kind === 'S') {
          await write(settings, 'S', { id, algorithm: question.algorithm }, [Buffer.alloc(32, 0x11)]);
        } else if (question.kind === 'T') {
          await write(settings, 'T', { id }, [Buffer.alloc(32, 0x22)]);
        } else {
          const { ocspUrls, crlUrls } = question;
          await write(settings, 'V', { id, ocspUrls, crlUrls }, ['certificate', 'issuer', 'ocsp request'].map((text) => Buffer.from(text)));
        }
        const answer = await input.next();
        if (answer?.kind !== question.kind.toLowerCase()) {
          process.stderr.write(`expected ${question.kind.toLowerCase()}, got ${answer?.kind ?? 'nothing'}`, () => process.exit(2));

          return;
        }
        signing.push({ kind: answer.kind, header: answer.header, blobs: answer.blobs.map((blob) => blob.toString('hex')) });
      }
      const reply: Record<string, unknown> = { id, pages: 1, diagnostics: [], timings: {}, ...settings.reply };
      for (const [field, values] of Object.entries(settings.memory ?? {})) {
        reply[field] = values[Math.min(documents, values.length) - 1];
      }
      const limits: Record<string, unknown> = {};
      for (const name of ['memoryBudget', 'timeLimit']) {
        if (name in header) {
          limits[name] = header[name];
        }
      }
      const report = { kind, limits, answers, signing, fonts, args: process.argv.slice(2), header };
      await write(settings, 'P', reply, [Buffer.from(`%PDF-fake pid=${process.pid} n=${documents}\n${JSON.stringify(report)}`)]);
    } else if (kind === 'F') {
      const font = blobs[0]?.toString() ?? '';
      if (font === 'not a font') {
        await write(settings, 'E', { message: 'the font cannot be read', diagnostics: [] });
      } else {
        fonts.push(font);
        await write(settings, 'K', { faces: 1 });
      }
    } else {
      await write(settings, 'E', { message: `unknown message \`${kind}\``, diagnostics: [] });
    }
  }
}

/** The frames of the standard input, one after the other; undefined once it has ended. */
function frames(): { next: () => Promise<Frame | undefined> } {
  let buffer = Buffer.alloc(0);
  let ended = false;
  let wake: (() => void) | undefined;
  process.stdin.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    wake?.();
  });
  process.stdin.on('end', () => {
    ended = true;
    wake?.();
  });

  return {
    async next(): Promise<Frame | undefined> {
      for (;;) {
        if (buffer.length >= 4) {
          const length = buffer.readUInt32LE(0);
          if (buffer.length >= 4 + length) {
            const body = buffer.subarray(4, 4 + length);
            buffer = buffer.subarray(4 + length);
            const headerLength = body.readUInt32LE(1);
            const header = JSON.parse(body.toString('utf8', 5, 5 + headerLength)) as Record<string, unknown>;
            const blobs: Buffer[] = [];
            let offset = 5 + headerLength;
            for (const blobLength of (header['blobs'] ?? []) as number[]) {
              blobs.push(body.subarray(offset, offset + blobLength));
              offset += blobLength;
            }

            return { kind: String.fromCharCode(body[0] ?? 0), header, blobs };
          }
        }
        if (ended) {
          return undefined;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    },
  };
}

async function write(settings: Settings, kind: string, header: Record<string, unknown>, blobs: Buffer[] = []): Promise<void> {
  const json = Buffer.from(JSON.stringify(blobs.length > 0 ? { ...header, blobs: blobs.map((blob) => blob.length) } : header));
  const head = Buffer.alloc(9);
  head.writeUInt32LE(5 + json.length + blobs.reduce((sum, blob) => sum + blob.length, 0), 0);
  head.write(kind, 4, 'latin1');
  head.writeUInt32LE(json.length, 5);
  const frame = Buffer.concat([head, json, ...blobs]);
  if (settings.split !== true) {
    process.stdout.write(frame);

    return;
  }
  for (let offset = 0; offset < frame.length; offset += 7) {
    process.stdout.write(frame.subarray(offset, offset + 7));
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}
