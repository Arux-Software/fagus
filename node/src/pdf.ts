import { writeFile } from 'node:fs/promises';
import { Diagnostic } from './diagnostic.ts';
import { FagusError } from './errors.ts';
import { filePath, oneOf, string } from './internal/arguments.ts';
import { own, type Header } from './internal/channel.ts';
import { Layout } from './layout.ts';

const DISPOSITIONS = ['inline', 'attachment'] as const;

/**
 * A rendered PDF with what Fagus noticed while rendering it.
 */
export class Pdf {
  /**
   * The PDF file. A rendered PDF's bytes start at the start of their own memory block, so
   * `bytes.buffer` holds exactly the PDF.
   */
  readonly bytes: Uint8Array;

  /** The number of pages. */
  readonly pages: number;

  /**
   * CSS that was ignored, resources that could not be loaded, and other notes, in the order they
   * were found. Empty for a clean document.
   */
  readonly diagnostics: readonly Diagnostic[];

  /** Milliseconds per phase: `parse`, `style`, `layout`, `paint`, `pdf`. */
  readonly timings: Readonly<Record<string, number>>;

  readonly #layout: Layout | undefined;

  /**
   * A PDF made without rendering, as tests make one.
   *
   * @param layout where the elements ended up, if the document asked for it
   */
  constructor(
    bytes: Uint8Array,
    pages: number,
    diagnostics: readonly Diagnostic[] = [],
    timings: Readonly<Record<string, number>> = {},
    layout?: Layout,
  ) {
    this.bytes = bytes;
    this.pages = pages;
    this.diagnostics = diagnostics;
    this.timings = timings;
    this.#layout = layout;
  }

  /**
   * The PDF of a worker's answer (`P`): its header and its first data block, copied, so that the
   * PDF's bytes own their memory (`bytes.buffer` holds the PDF and nothing else).
   *
   * @internal
   */
  static fromReply(reply: Header, blob: Uint8Array): Pdf {
    const bytes = own(blob);
    const pages = reply['pages'];
    const timings: Record<string, number> = {};
    const reported = reply['timings'];
    if (typeof reported === 'object' && reported !== null && !Array.isArray(reported)) {
      for (const [phase, milliseconds] of Object.entries(reported)) {
        timings[phase] = typeof milliseconds === 'number' ? milliseconds : Number(milliseconds) || 0;
      }
    }
    const layout = reply['layout'];

    return new Pdf(
      bytes,
      typeof pages === 'number' && Number.isFinite(pages) ? Math.trunc(pages) : 0,
      Diagnostic.listFromJson(reply['diagnostics']),
      timings,
      typeof layout === 'object' && layout !== null && !Array.isArray(layout) ? Layout.fromJson(layout) : undefined,
    );
  }

  /**
   * The `Content-Disposition` header for `filename`, to send the PDF from a server: `inline` to
   * show it in the browser, `attachment` to download it. Control characters and slashes are left
   * out, and a name that is not plain ASCII also goes as `filename*` (RFC 6266), with an ASCII
   * `filename` for older clients.
   *
   *     response.setHeader('Content-Disposition', Pdf.contentDisposition('inline', 'invoice.pdf'));
   *
   * @throws InvalidArgumentError for a disposition that is neither `inline` nor `attachment`
   */
  static contentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
    const type = oneOf(disposition, DISPOSITIONS, 'disposition', 'dispositions');
    let name = string(filename, 'The file name').replace(/[\x00-\x1F\x7F]/g, '').replace(/[/\\]/g, '_');
    // What PHP's trim() takes away; control characters are gone already.
    if (/^ *$/.test(name)) {
      name = 'document.pdf';
    }
    // One `_` for each character, or for each half of a broken surrogate pair.
    const fallback = name.replace(/[^\x20-\x7E]|[%"]/gu, '_');
    const header = `${type}; filename="${fallback}"`;

    return fallback === name ? header : `${header}; filename*=UTF-8''${encodeRfc3986(name)}`;
  }

  /**
   * Where the elements with an `id` ended up: their pages and boxes, and the rows of their
   * tables.
   *
   * @throws FagusError when the document was rendered without `reportLayout()`
   */
  layout(): Layout {
    if (this.#layout === undefined) {
      throw new FagusError(
        'The layout was not reported; render the document with reportLayout() to read it, with a fagus binary of this release.',
      );
    }

    return this.#layout;
  }

  /**
   * Writes the PDF to `path`.
   *
   * @throws InvalidArgumentError for an empty path
   * @throws FagusError when it cannot be written
   */
  async save(path: string): Promise<void> {
    filePath(path, 'The path to save the PDF to');
    try {
      await writeFile(path, this.bytes);
    } catch (error) {
      throw new FagusError(`The PDF could not be written to \`${path}\`.`, { cause: error });
    }
  }
}

/**
 * A string percent-encoded as PHP's rawurlencode() does it: every byte of its UTF-8 but the
 * unreserved characters of RFC 3986. encodeURIComponent() leaves `!'()*` as they are, and throws
 * at half a surrogate pair, which becomes U+FFFD here.
 */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value.toWellFormed()).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
