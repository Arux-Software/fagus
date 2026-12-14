import { inspect, type InspectOptions } from 'node:util';
import { Engine, type RenderOptions, type WorkerInfo } from './engine.ts';
import { EngineError, UnknownMessageError, typeName } from './errors.ts';
import { bytes, filePath, optionalString, readPdf } from './internal/arguments.ts';
import type { Frame, Header } from './internal/channel.ts';
import { sharedEngine } from './internal/shared.ts';
import { SINCE, supports } from './internal/version.ts';
import { Pdf } from './pdf.ts';
import { Signature } from './signature.ts';

/**
 * A finished PDF to sign: made by Fagus earlier or by any other program, signed as it is, as an
 * incremental update, so that the PDF given stays byte for byte the start of the signed one, as
 * for an invoice stored when it was issued and signed later. Every method returns a changed copy;
 * the signing itself never changes.
 *
 *     await Fagus.sign(invoice, Signature.fromPkcs12('firma.p12', password)).save('signed.pdf');
 *
 * A PDF signed already gets another signature beside the ones it has; one certified to allow no
 * changes is refused, as is a certification of a PDF signed already. A visible signature shows in
 * an area of a page ({@link Signature.visibleAt}); {@link Signature.visibleOn} needs the HTML of a
 * document, and the engine refuses it. An encrypted PDF needs one of its passwords
 * ({@link Sign.password}). Needs the binary of release 1.4.0 or later.
 */
export class Sign {
  readonly #pdf: Uint8Array;
  readonly #signature: Signature;
  readonly #password: string | undefined;

  private constructor(pdf: Uint8Array, signature: Signature, password: string | undefined) {
    if (!(signature instanceof Signature)) {
      throw new TypeError(`A PDF is signed with a Signature, not ${typeName(signature)}.`);
    }
    this.#pdf = pdf;
    this.#signature = signature;
    this.#password = password;
  }

  /**
   * The PDF `pdf` (the bytes of a PDF file, or a rendered {@link Pdf}), to sign with `signature`.
   * The bytes are not copied.
   */
  static of(pdf: Pdf | Uint8Array, signature: Signature): Sign {
    return new Sign(pdf instanceof Pdf ? pdf.bytes : bytes(pdf, 'The PDF to sign'), signature, undefined);
  }

  /**
   * The PDF file at `path`, read now, to sign with `signature`.
   *
   * @throws FagusError when the file cannot be read
   */
  static file(path: string, signature: Signature): Sign {
    return new Sign(readPdf(path), signature, undefined);
  }

  /**
   * The user or the owner password of an encrypted PDF: either opens it, but only the owner
   * password signs one whose permissions forbid adding form fields. Null forgets it.
   */
  password(password: string | null): Sign {
    return new Sign(this.#pdf, this.#signature, optionalString(password, 'The password of the PDF'));
  }

  /**
   * Signs the PDF with `engine`, or with the shared engine of `Fagus.engine()`, answering what the
   * signature asks (a signer of its own, a timestamp, revocation data) as a render does. The
   * signal cancels it as it cancels a render.
   *
   * @throws RenderError when the PDF cannot be signed (it cannot be read, needs a password, or is
   *   certified to allow no changes), or the signing exceeds its limits
   * @throws EngineError when the binary is older than signing finished PDFs (1.4.0), or the
   *   engine cannot be started or stops
   */
  async render(engine?: Engine, options: RenderOptions = {}): Promise<Pdf> {
    if (engine !== undefined && !(engine instanceof Engine)) {
      throw new TypeError(`render() takes an Engine, or undefined for the shared one, not ${typeName(engine)}.`);
    }
    const [header, blobs] = this.request(0);
    let worker: WorkerInfo | undefined;
    let reply: Frame;
    try {
      reply = await (engine ?? sharedEngine()).exchange('G', header, blobs, {
        // A binary older than signing is refused before anything is sent. One of this package's
        // version is asked even while that is older, as before a release; a released binary of
        // that version that cannot sign answers with an `E` without `id`, refused below.
        check: (info) => {
          worker = info;
          if (!supports(info.version, SINCE.sign)) {
            throw EngineError.cannotSign(info.binary, info.version);
          }
        },
        onMessage: (message) => this.#signature.answer(message),
        signal: options.signal,
      });
    } catch (error) {
      if (error instanceof UnknownMessageError) {
        throw EngineError.cannotSign(worker?.binary, worker?.version);
      }
      throw error;
    }
    // Never hand out a PDF as signed that is not.
    if (reply.header['signed'] !== true) {
      throw EngineError.withoutSignature();
    }

    return Pdf.fromReply(reply.header, reply.blobs[0] ?? new Uint8Array());
  }

  /**
   * Signs the PDF and writes it to `path`. Resolves with the signed PDF.
   *
   * @throws InvalidArgumentError for an empty path, before anything is sent
   */
  async save(path: string, engine?: Engine, options: RenderOptions = {}): Promise<Pdf> {
    filePath(path, 'The path to save the PDF to');
    const pdf = await this.render(engine, options);
    await pdf.save(path);

    return pdf;
  }

  /**
   * The sign request of the worker protocol (`G`): its header and data blocks, the PDF first,
   * exactly as the PHP package builds them.
   *
   * @internal
   */
  request(id: number): [Header, Uint8Array[]] {
    const blobs: Uint8Array[] = [this.#pdf];
    const add = (data: Uint8Array): number => blobs.push(data) - 1;
    const header: Header = { id, pdf: 0, signature: this.#signature.header(add) };
    if (this.#password !== undefined && this.#password !== '') {
      header['password'] = this.#password;
    }

    return [header, blobs];
  }

  /**
   * What is signed, without the password of the PDF or the key of the signature, for
   * `util.inspect()` and `console.log()`.
   *
   * @internal
   */
  [inspect.custom](depth: number, options: InspectOptions): string {
    const shown = { bytes: this.#pdf.byteLength, password: this.#password !== undefined, signature: this.#signature };

    return depth < 0 ? '[Sign]' : `Sign ${inspect(shown, options)}`;
  }
}
