import { Engine, type RenderOptions, type WorkerInfo } from './engine.ts';
import { EngineError, InvalidArgumentError, UnknownMessageError, typeName } from './errors.ts';
import { bytes, filePath, flag, optionalString, readPdf, string, utc } from './internal/arguments.ts';
import type { Frame, Header } from './internal/channel.ts';
import { sharedEngine } from './internal/shared.ts';
import { SINCE, supports } from './internal/version.ts';
import { Pdf } from './pdf.ts';

/**
 * The pages to take of a PDF, counted from 1, in that order: a page number, or page numbers and
 * ranges of them separated by commas, such as `'1-3'`, `'4-'` (to the last page) or
 * `'1-3,5,8-'`.
 */
export type Pages = number | string;

interface Input {
  readonly data: Uint8Array;
  readonly pages: string | undefined;
}

interface State {
  readonly inputs: readonly Input[];
  readonly title: string | undefined;
  readonly authors: readonly string[];
  readonly language: string | undefined;
  /** As the header has it, in UTC. */
  readonly created: string | undefined;
  readonly keepLinks: boolean;
  readonly keepTags: boolean;
}

/**
 * PDFs to merge into one: their pages, or some of them, one after another. Every method returns a
 * changed copy; the merge itself never changes.
 *
 *     await Fagus.merge([invoice, terms]).save('rechnung.pdf');
 *
 * The pages keep their content, size and rotation. Their links, form fields, comments and
 * signatures are left out, as are the tags, outline, attachments (the invoice XML of Factur-X),
 * layers and metadata of the PDFs; the merged PDF is neither PDF/A nor PDF/UA. Encrypted PDFs
 * cannot be merged. {@link Merge.keepLinks} keeps the links and {@link Merge.keepTags} the tags;
 * the merged PDF of PDF/UA-1 files whose tags it keeps is PDF/UA-1:
 *
 *     await Fagus.merge([letter, report]).keepLinks().keepTags().title('Briefe').save('briefe.pdf');
 *
 * Merging needs the binary of release 1.2.0 or later.
 */
export class Merge {
  readonly #state: State;

  private constructor(state: State) {
    this.#state = state;
  }

  /**
   * A merge of the PDFs `pdfs`, every page of each: the bytes of PDF files, or rendered
   * {@link Pdf}s.
   */
  static of(pdfs: Iterable<Pdf | Uint8Array> = []): Merge {
    if (typeof pdfs === 'string' || typeof (pdfs as Partial<Iterable<unknown>> | null)?.[Symbol.iterator] !== 'function' || pdfs instanceof Uint8Array) {
      throw new TypeError(`Merge.of() takes an array of PDFs, not ${typeName(pdfs)}.`);
    }
    let merge = new Merge({
      inputs: [],
      title: undefined,
      authors: [],
      language: undefined,
      created: undefined,
      keepLinks: false,
      keepTags: false,
    });
    for (const pdf of pdfs) {
      merge = merge.add(pdf);
    }

    return merge;
  }

  /**
   * Adds the PDF `pdf` (the bytes of a PDF file, or a rendered {@link Pdf}, never a path): every
   * page, or the pages `pages`, counted from 1, such as `2`, `'1-3'`, `'4-'` (to the last page) or
   * `'1-3,5,8-'`, in that order. The bytes are not copied.
   *
   * @throws InvalidArgumentError for pages that are no page numbers and ranges of them
   */
  add(pdf: Pdf | Uint8Array, pages?: Pages | null): Merge {
    const input: Input = { data: pdf instanceof Pdf ? pdf.bytes : bytes(pdf, 'A PDF to merge'), pages: checkPages(pages) };

    return this.#with({ inputs: [...this.#state.inputs, input] });
  }

  /**
   * Adds the PDF file at `path`, read now, as {@link Merge.add} adds the bytes of one.
   *
   * @throws FagusError when the file cannot be read
   * @throws InvalidArgumentError for pages that are no page numbers and ranges of them
   */
  addFile(path: string, pages?: Pages | null): Merge {
    return this.add(readPdf(path), pages);
  }

  /** The title of the merged PDF, which viewers show in place of the file name; null for none. */
  title(title: string | null): Merge {
    return this.#with({ title: optionalString(title, 'The title') });
  }

  /** The authors of the merged PDF. */
  author(...authors: string[]): Merge {
    return this.#with({ authors: authors.map((author) => string(author, 'An author')) });
  }

  /** The language of the merged PDF, such as `de-DE`; null for none. */
  language(language: string | null): Merge {
    return this.#with({ language: optionalString(language, 'The language') });
  }

  /**
   * The creation date written into the merged PDF, in UTC to the second. Without one, it has
   * none, and the same PDFs give the same bytes.
   *
   * @throws InvalidArgumentError for an invalid Date
   */
  created(date: Date): Merge {
    return this.#with({ created: utc(date, 'created', 'The creation date') });
  }

  /**
   * Keeps the links of the pages: those to web addresses, and those to pages of the same PDF that
   * the merge takes, which then lead to the first page of the merged PDF that is that page of the
   * same input. Links to pages it leaves out, to other files, and those that run scripts are left
   * out. Needs the binary of release 1.3.0 or later.
   */
  keepLinks(keep = true): Merge {
    return this.#with({ keepLinks: flag(keep, 'keepLinks()') });
  }

  /**
   * Keeps the tags of the PDFs: the structure tree of each, with what is on the pages the merge
   * takes, becomes a part of the merged PDF's. With only PDF/UA-1 files, the merged PDF is
   * PDF/UA-1 as well; it then needs a {@link Merge.title}, and a {@link Merge.language} unless the
   * files share one. Needs the binary of release 1.3.0 or later.
   */
  keepTags(keep = true): Merge {
    return this.#with({ keepTags: flag(keep, 'keepTags()') });
  }

  /** How many PDFs are added. */
  get count(): number {
    return this.#state.inputs.length;
  }

  /**
   * Merges the PDFs with `engine`, or with the shared engine of `Fagus.engine()`. The signal
   * cancels the merge as it cancels a render. The PDF has no diagnostics, and timings with only
   * `pdf`.
   *
   * @throws InvalidArgumentError when no PDF is added
   * @throws RenderError when a PDF cannot be merged (it cannot be read, is encrypted, or lacks a
   *   page to take), or the merge exceeds its limits
   * @throws EngineError when the binary is older than merging (1.2.0), or than keeping the links
   *   or tags it is asked to keep (1.3.0), or the engine cannot be started or stops
   */
  async render(engine?: Engine, options: RenderOptions = {}): Promise<Pdf> {
    if (engine !== undefined && !(engine instanceof Engine)) {
      throw new TypeError(`render() takes an Engine, or undefined for the shared one, not ${typeName(engine)}.`);
    }
    if (this.#state.inputs.length === 0) {
      throw InvalidArgumentError.nothingToMerge();
    }
    const [header, blobs] = this.request(0);
    // An older binary would ignore what to keep and merge without it.
    const keeps = ['keepLinks', 'keepTags'].filter((keep) => keep in header);
    let worker: WorkerInfo | undefined;
    let reply: Frame;
    try {
      reply = await (engine ?? sharedEngine()).exchange('M', header, blobs, {
        // A binary older than merging is refused before anything is sent; the binary of this
        // package's release merges, also before its version says so.
        check: (info) => {
          worker = info;
          if (!supports(info.version, SINCE.merge)) {
            throw EngineError.cannotMerge(info.binary, info.version);
          }
          if (keeps.length > 0 && !supports(info.version, SINCE.mergeKeep)) {
            throw EngineError.cannotKeep(info.binary, info.version, keeps);
          }
        },
        signal: options.signal,
      });
    } catch (error) {
      // A worker that does not know the request answers it without its `id`, and goes on.
      if (error instanceof UnknownMessageError) {
        throw EngineError.cannotMerge(worker?.binary, worker?.version);
      }
      throw error;
    }

    return Pdf.fromReply(reply.header, reply.blobs[0] ?? new Uint8Array());
  }

  /**
   * Merges the PDFs and writes the merged PDF to `path`. Resolves with the PDF.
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
   * The merge request of the worker protocol (`M`): its header and data blocks, exactly as the
   * PHP package builds them. A PDF added more than once (the same bytes) goes once.
   *
   * @internal
   */
  request(id: number): [Header, Uint8Array[]] {
    const state = this.#state;
    const blobs: Uint8Array[] = [];
    const inputs: Header[] = [];
    for (const { data, pages } of state.inputs) {
      let blob = blobs.findIndex((known) => same(known, data));
      if (blob === -1) {
        blob = blobs.push(data) - 1;
      }
      inputs.push(pages === undefined ? { blob } : { blob, pages });
    }
    const header: Header = { id, inputs };
    if (state.title !== undefined) {
      header['title'] = state.title;
    }
    if (state.authors.length > 0) {
      header['authors'] = [...state.authors];
    }
    if (state.language !== undefined) {
      header['language'] = state.language;
    }
    if (state.created !== undefined) {
      header['created'] = state.created;
    }
    if (state.keepLinks) {
      header['keepLinks'] = true;
    }
    if (state.keepTags) {
      header['keepTags'] = true;
    }

    return [header, blobs];
  }

  #with(changes: Partial<State>): Merge {
    return new Merge({ ...this.#state, ...changes });
  }
}

/**
 * The pages as the protocol takes them, checked as the engine checks them and as the PHP package
 * does: page numbers from 1 and ranges of them (`1-3`, `4-`), separated by commas, with spaces
 * around them allowed. Undefined for every page.
 */
function checkPages(pages: unknown): string | undefined {
  if (pages === undefined || pages === null) {
    return undefined;
  }
  if (typeof pages === 'number' ? !Number.isInteger(pages) : typeof pages !== 'string') {
    throw new TypeError(`The pages must be a whole number or a string, not ${typeof pages === 'number' ? pages : typeName(pages)}.`);
  }
  const text = String(pages);
  // What PHP's \s and trim() take: no other white space.
  const number = /^[ \t\n\x0B\f\r]*\d+[ \t\n\x0B\f\r]*$/;
  for (const item of text.split(',')) {
    const dash = item.indexOf('-');
    let numbers = dash === -1 ? [item] : [item.slice(0, dash), item.slice(dash + 1)];
    if (numbers.length === 2 && /^[ \t\n\r\0\x0B]*$/.test(numbers[1] ?? '')) {
      numbers = [item.slice(0, dash)];
    }
    for (const part of numbers) {
      if (!number.test(part)) {
        throw InvalidArgumentError.invalidPages(text, 'expected page numbers and ranges like `1-3,5,8-`');
      }
      if (Number(part) === 0) {
        throw InvalidArgumentError.invalidPages(text, 'pages count from 1');
      }
    }
    if (numbers.length === 2 && Number(numbers[1]) < Number(numbers[0])) {
      throw InvalidArgumentError.invalidPages(text, 'a range ends before it begins');
    }
  }

  return text;
}

/** Whether two PDFs are the same bytes, as PHP compares strings. */
function same(a: Uint8Array, b: Uint8Array): boolean {
  return a === b || (a.byteLength === b.byteLength && Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(b));
}
