import { Document } from './document.ts';
import type { Engine } from './engine.ts';
import { sharedEngine, useSharedEngine } from './internal/shared.ts';
import { Merge } from './merge.ts';
import type { Pdf } from './pdf.ts';
import { Sign } from './sign.ts';
import type { Signature } from './signature.ts';

/**
 * HTML and CSS to PDF.
 *
 *     await Fagus.html('<h1>Rechnung</h1>').save('rechnung.pdf');
 */
export class Fagus {
  private constructor() {}

  /** A document from HTML. */
  static html(html: string | Uint8Array): Document {
    return Document.html(html);
  }

  /** An XHTML document, parsed as XML. */
  static xhtml(xml: string | Uint8Array): Document {
    return Document.xhtml(xml);
  }

  /**
   * PDFs to merge into one, every page of each, one after another: the bytes of PDF files, or
   * rendered {@link Pdf}s. {@link Merge.add} adds more, or some pages of one.
   */
  static merge(pdfs: Iterable<Pdf | Uint8Array> = []): Merge {
    return Merge.of(pdfs);
  }

  /**
   * A finished PDF to sign with `signature`: the bytes of a PDF file, or a rendered {@link Pdf}.
   * {@link Fagus.signFile} signs a file.
   */
  static sign(pdf: Pdf | Uint8Array, signature: Signature): Sign {
    return Sign.of(pdf, signature);
  }

  /**
   * The PDF file at `path`, read now, to sign with `signature`.
   *
   * @throws FagusError when the file cannot be read
   */
  static signFile(path: string, signature: Signature): Sign {
    return Sign.file(path, signature);
  }

  /**
   * The engine documents render with unless one is given: the one set with
   * {@link Fagus.useEngine}, or one with the binary from FAGUS_BINARY, the platform package or the
   * PATH, made when it is first needed.
   */
  static engine(): Engine {
    return sharedEngine();
  }

  /**
   * Sets the engine documents render with unless one is given; null forgets it, so that the next
   * render makes one with the defaults. The engine made by {@link Fagus.engine} is closed when it
   * is replaced; one that was given here is left to whoever made it.
   */
  static useEngine(engine: Engine | null): void {
    useSharedEngine(engine);
  }
}
