import { Engine, type RenderOptions, type Reply } from './engine.ts';
import { EngineError, InvalidArgumentError, RenderError, typeName } from './errors.ts';
import { data, fileName, filePath, flag, oneOf, optionalString, string, utc } from './internal/arguments.ts';
import type { Frame, Header } from './internal/channel.ts';
import { sharedEngine } from './internal/shared.ts';
import { Pdf } from './pdf.ts';
import { Signature } from './signature.ts';

/**
 * A PDF/A level. PDF/A-1b is PDF 1.4 without transparency; PDF/A-3 allows attachments of any
 * type, as ZUGFeRD and Factur-X need; PDF/A-4 is PDF 2.0, and PDF/A-4f allows attachments of any
 * type too. The levels ending in `a` are tagged for accessibility.
 */
export type Conformance = '1b' | '2b' | '2u' | '2a' | '3b' | '3u' | '3a' | '4' | '4e' | '4f';

/** The profile of a ZUGFeRD or Factur-X invoice. */
export type InvoiceProfile = 'minimum' | 'basicwl' | 'basic' | 'en16931' | 'extended' | 'xrechnung';

/** How an attached file relates to the document (PDF 2.0 `AFRelationship`). */
export type Relationship = 'source' | 'data' | 'alternative' | 'supplement' | 'unspecified';

/**
 * Something the reader of an encrypted PDF may do without the owner password: `print` (in full
 * quality), `print-low-quality` (only as a low-resolution image), `modify` (the content), `copy`
 * (text and images), `annotate` (add comments and fill in form fields), `fill-forms` (also without
 * `annotate`) and `assemble` (insert, delete and rotate pages, change bookmarks). Viewers enforce
 * the permissions; whoever can open the file can read its content.
 */
export type Permission = 'print' | 'print-low-quality' | 'modify' | 'copy' | 'annotate' | 'fill-forms' | 'assemble';

/**
 * What a viewer shows beside the pages when it opens the PDF: nothing, the outline (the
 * bookmarks), the thumbnails of the pages, the pages in full-screen mode, the attachments or the
 * layers. PDF/A-1b has neither `attachments` nor `layers`.
 */
export type PageMode = 'none' | 'outlines' | 'thumbnails' | 'full-screen' | 'attachments' | 'layers';

/**
 * How a viewer lays the pages out when it opens the PDF: one page at a time, one column, two
 * columns with the odd pages on the left or on the right (the first page alone, as a cover), or two
 * pages at a time, the odd pages on the left or on the right. PDF/A-1b has neither
 * `two-page-left` nor `two-page-right`.
 */
export type PageLayout = 'single-page' | 'one-column' | 'two-column-left' | 'two-column-right' | 'two-page-left' | 'two-page-right';

/** How large a viewer shows the pages when it opens the PDF, where it is no number of percent. */
export type Zoom = 'fit-page' | 'fit-width';

const CONFORMANCES: readonly Conformance[] = ['1b', '2b', '2u', '2a', '3b', '3u', '3a', '4', '4e', '4f'];
const PROFILES: readonly InvoiceProfile[] = ['minimum', 'basicwl', 'basic', 'en16931', 'extended', 'xrechnung'];
const RELATIONSHIPS: readonly Relationship[] = ['source', 'data', 'alternative', 'supplement', 'unspecified'];
const PERMISSIONS: readonly Permission[] = ['print', 'print-low-quality', 'modify', 'copy', 'annotate', 'fill-forms', 'assemble'];
const PAGE_MODES: readonly PageMode[] = ['none', 'outlines', 'thumbnails', 'full-screen', 'attachments', 'layers'];
const PAGE_LAYOUTS: readonly PageLayout[] = ['single-page', 'one-column', 'two-column-left', 'two-column-right', 'two-page-left', 'two-page-right'];
const ZOOMS: readonly Zoom[] = ['fit-page', 'fit-width'];

/**
 * Answers the engine's request for a resource: the data of `url`, as written in the document, or
 * null (or undefined) when it does not have it. It may answer with a promise.
 */
export type Resolver = (url: string) => ResolvedData | PromiseLike<ResolvedData>;

/**
 * Answers the engine's request for many resources at once: the data of the URLs it has, by URL,
 * in a Map or an object. It may answer with a promise.
 */
export type ManyResolver = (urls: string[]) => ResolvedMany | PromiseLike<ResolvedMany>;

/** The data of a resource, or null or undefined for one that is not found. */
export type ResolvedData = Uint8Array | string | null | undefined;

/** The data of resources by URL; a URL that is left out, or has null or undefined, is not found. */
export type ResolvedMany = ReadonlyMap<string, ResolvedData> | Readonly<Record<string, ResolvedData>>;

export interface AttachOptions {
  /** The media type of the file; `application/octet-stream` if left out. */
  readonly mime?: string | undefined;
  /** How the file relates to the document; `unspecified` if left out. */
  readonly relationship?: Relationship | undefined;
  /** What the file is; its name if left out (PDF/A-3 and PDF/UA require a description). */
  readonly description?: string | null | undefined;
}

export interface FacturXOptions {
  /** The profile of the invoice; the one the XML declares if left out. */
  readonly profile?: InvoiceProfile | null | undefined;
  /** The `Version` of the Factur-X XMP metadata; `1.0` if left out. */
  readonly version?: string | null | undefined;
  /** The description of the attached XML; `Factur-X/ZUGFeRD invoice` if left out. */
  readonly description?: string | null | undefined;
}

export interface EncryptOptions {
  /** The password needed to open the PDF; without one, it opens without a password. */
  readonly userPassword?: string | null | undefined;
  /** The password that lifts the restrictions; without one, a random password nobody knows. */
  readonly ownerPassword?: string | null | undefined;
  /**
   * What the reader may do without the owner password: everything if left out, nothing beyond
   * reading if empty.
   */
  readonly permissions?: readonly Permission[] | null | undefined;
}

export interface InitialViewOptions {
  /** What the viewer shows beside the pages. */
  readonly pageMode?: PageMode | null | undefined;
  /** How it lays the pages out. */
  readonly pageLayout?: PageLayout | null | undefined;
  /** `fit-page`, `fit-width` or a number of percent above 0 (100 is the actual size). */
  readonly zoom?: Zoom | number | null | undefined;
  /** The page the PDF opens at, from 1. */
  readonly page?: number | null | undefined;
  /** Whether the viewer sizes its window to the first page shown. */
  readonly fitWindow?: boolean | undefined;
  /** Whether the viewer centers its window on the screen. */
  readonly centerWindow?: boolean | undefined;
}

/**
 * What a signature adds to a render request: `sign(signature)` sets `signing` in the state of the
 * document, `request()` writes the `signature` field of the header with `header()`, which adds
 * the signature's files as data blocks through `add`, and the questions of the worker while it
 * signs (`S`, `T`, `V`) go to `answer()`, which replies with `s`, `t` or `v`. What a callback
 * throws ends the request with it and stops the worker, as in the PHP package. A `P` without
 * `signed: true` is refused.
 */
interface Signing {
  header(add: (data: Uint8Array) => number): Header;
  answer(message: Frame): Promise<Reply>;
}

interface Attachment {
  readonly name: string;
  readonly data: Uint8Array;
  readonly mime: string;
  readonly relationship: Relationship;
  readonly description: string | null;
}

interface Invoice {
  readonly xml: Uint8Array;
  readonly profile: InvoiceProfile | undefined;
  readonly version: string | undefined;
  readonly description: string | undefined;
}

interface State {
  readonly html: Uint8Array;
  readonly xhtml: boolean;
  readonly base: string | undefined;
  readonly root: string | undefined;
  readonly stylesheets: readonly { readonly name: string; readonly css: Uint8Array }[];
  /** By URL; a URL given again keeps its place, as in PHP's arrays. */
  readonly resources: ReadonlyMap<string, Uint8Array>;
  readonly resolver: Resolver | undefined;
  readonly manyResolver: ManyResolver | undefined;
  readonly conformance: Conformance | undefined;
  readonly tagged: boolean;
  readonly accessible: boolean;
  readonly forms: boolean;
  readonly imageQuality: number | undefined;
  readonly attachments: readonly Attachment[];
  readonly invoice: Invoice | undefined;
  /** As the header has it, in UTC; a Date could still change after it was given. */
  readonly created: string | undefined;
  readonly encryption: Header | undefined;
  readonly view: Header | undefined;
  readonly signing: Signing | undefined;
  readonly strict: boolean;
  readonly reportLayout: boolean;
}

/**
 * A document to render. Every method returns a changed copy; the document itself never changes,
 * so a base document can be built once and variants derived from it.
 *
 * HTML, style sheets and data are given as strings, which are encoded as UTF-8, or as bytes. Bytes
 * are not copied: a Uint8Array that changes after it was given renders as it is then.
 *
 *     const pdf = await Document.html('<h1>Rechnung</h1>').pdfA('3b').render();
 */
export class Document {
  readonly #state: State;

  private constructor(state: State) {
    this.#state = state;
  }

  /** A document from HTML. */
  static html(html: string | Uint8Array): Document {
    return Document.#of(data(html, 'The HTML'), false);
  }

  /**
   * An XHTML document, parsed as XML as browsers parse `.xhtml` files: CDATA sections and
   * empty-element tags (`<div/>`) work, names are case-sensitive and nothing is implied.
   */
  static xhtml(xml: string | Uint8Array): Document {
    return Document.#of(data(xml, 'The XHTML'), true);
  }

  static #of(html: Uint8Array, xhtml: boolean): Document {
    return new Document({
      html,
      xhtml,
      base: undefined,
      root: undefined,
      stylesheets: [],
      resources: new Map(),
      resolver: undefined,
      manyResolver: undefined,
      conformance: undefined,
      tagged: true,
      accessible: false,
      forms: false,
      imageQuality: undefined,
      attachments: [],
      invoice: undefined,
      created: undefined,
      encryption: undefined,
      view: undefined,
      signing: undefined,
      strict: false,
      reportLayout: false,
    });
  }

  /**
   * The directory that relative URLs (style sheets, images, fonts) resolve against. Only files
   * inside it are read, unless `root()` allows a larger directory. Without it, no files are read.
   */
  baseDirectory(directory: string): Document {
    return this.#with({ base: string(directory, 'The base directory') });
  }

  /** The directory that files may be read from; it must contain the base directory. */
  root(directory: string): Document {
    return this.#with({ root: string(directory, 'The root') });
  }

  /**
   * Adds a style sheet after those of the document. `name` is the source that diagnostics name
   * for it.
   */
  stylesheet(css: string | Uint8Array, name = 'stylesheet'): Document {
    const stylesheet = { name: string(name, 'The name of a style sheet'), css: data(css, 'The style sheet') };

    return this.#with({ stylesheets: [...this.#state.stylesheets, stylesheet] });
  }

  /**
   * Hands over the data of a resource the document refers to, by its URL as written there. A
   * later call with the same URL replaces the data.
   */
  resource(url: string, content: string | Uint8Array): Document {
    const key = string(url, 'The URL of a resource');
    const resources = new Map(this.#state.resources);
    resources.set(key, data(content, `The data of \`${key}\``));

    return this.#with({ resources });
  }

  /**
   * Answers requests for resources that are not handed over with `resource()`: the callback gets
   * the URL as written in the document and returns the data, or null, or a promise of either. It
   * is asked before a file is looked for; after null, the file inside the base directory (or root)
   * is read. Fagus itself never goes to the network. It replaces a resolver set with
   * `resolveMany()`.
   *
   * When the engine asks for many resources at once (the linked style sheets, then the fonts,
   * then the images of a document), the callback is called for all of them at once, without
   * waiting for one answer before the next call: it must cope with calls that overlap.
   */
  resolver(resolver: Resolver): Document {
    if (typeof resolver !== 'function') {
      throw new TypeError(`resolver() takes a function, not ${typeName(resolver)}.`);
    }

    return this.#with({ resolver, manyResolver: undefined });
  }

  /**
   * Answers requests for resources as `resolver()` does, many at once: the callback gets the URLs
   * the engine asks for together (the linked style sheets, then the fonts, then the images of a
   * document, at most 64 at a time) and returns the data of those it has, by URL, in a Map or an
   * object, or a promise of one. A URL it leaves out is not found. That lets it fetch them
   * concurrently. It replaces a resolver set with `resolver()`.
   */
  resolveMany(resolver: ManyResolver): Document {
    if (typeof resolver !== 'function') {
      throw new TypeError(`resolveMany() takes a function, not ${typeName(resolver)}.`);
    }

    return this.#with({ manyResolver: resolver, resolver: undefined });
  }

  /**
   * Writes the PDF as PDF/A: `1b`, `2b`, `2u`, `2a`, `3b`, `3u`, `3a`, `4`, `4e` or `4f`, in any
   * case.
   *
   * @throws InvalidArgumentError for a level that is none of these
   */
  pdfA(level: Conformance = '3b'): Document {
    return this.#with({ conformance: oneOf(level, CONFORMANCES, 'PDF/A level', 'levels') });
  }

  /**
   * Whether the PDF is tagged: with the logical structure of the document (headings, paragraphs,
   * lists, tables, images and links in reading order), which screen readers read. On by default;
   * without it, a PDF with many table cells is somewhat smaller and faster.
   */
  tagged(tagged = true): Document {
    return this.#with({ tagged: flag(tagged, 'tagged()') });
  }

  /**
   * Writes the PDF as PDF/UA-1, the standard for accessible PDF. The document needs a `<title>`, a
   * language (`<html lang>`) and alternative text for every image (`alt`, empty for decoration);
   * without them, rendering fails with a {@link RenderError}.
   */
  accessible(accessible = true): Document {
    return this.#with({ accessible: flag(accessible, 'accessible()') });
  }

  /**
   * Writes images as JPEGs of this quality, from 1 (smallest) to 100 (best), which makes a PDF
   * with photos much smaller: 80 is a good value for the screen and office printers. Only images
   * whose pixels are all opaque become a JPEG; those with transparent pixels, and images of
   * formats without loss (PNG, GIF, lossless WebP) that are smaller as they are, as logos and
   * charts, stay as they are, and so do JPEG and SVG images. `null`, the default, compresses the
   * pixels of all images without loss.
   *
   * @throws InvalidArgumentError for a quality below 1 or above 100
   */
  imageQuality(quality: number | null): Document {
    if (quality === null || quality === undefined) {
      return this.#with({ imageQuality: undefined });
    }
    if (typeof quality !== 'number' || !Number.isInteger(quality)) {
      throw new TypeError(`The image quality must be a whole number or null, not ${typeof quality === 'number' ? quality : typeName(quality)}.`);
    }
    if (quality < 1 || quality > 100) {
      throw InvalidArgumentError.imageQuality(quality);
    }

    return this.#with({ imageQuality: quality });
  }

  /**
   * Makes the form controls fields of an interactive form, which readers fill in in a PDF viewer:
   * text fields, text areas, checkboxes, radio buttons, drop-down lists, list boxes and the
   * buttons that submit (to an absolute `action`) or reset a form, named after their `name`, with
   * their values. Off by default: without it, controls print as they look, as in Chrome. Controls
   * in an `inert` element stay as they look.
   */
  forms(forms = true): Document {
    return this.#with({ forms: flag(forms, 'forms()') });
  }

  /**
   * Attaches a file to the PDF. Without a description, the name describes it (PDF/A-3 and PDF/UA
   * require one).
   *
   * @throws InvalidArgumentError for an empty name or one with control characters, or a
   *   relationship that is none of those of {@link Relationship}
   */
  attach(name: string, content: string | Uint8Array, options: AttachOptions = {}): Document {
    const attachment: Attachment = {
      name: fileName(name, 'The name of an attachment'),
      data: data(content, `The data of the attachment \`${name}\``),
      mime: string(options.mime ?? 'application/octet-stream', 'The media type of an attachment'),
      relationship: oneOf(options.relationship ?? 'unspecified', RELATIONSHIPS, 'relationship', 'relationships'),
      description: optionalString(options.description, 'The description of an attachment') ?? null,
    };

    return this.#with({ attachments: [...this.#state.attachments, attachment] });
  }

  /**
   * Makes the PDF an electronic invoice of ZUGFeRD or Factur-X: the XML is attached under the name
   * its profile requires and described in the XMP metadata, and the PDF conforms to PDF/A-3. The
   * profile is the one the XML declares unless it is given. `version` is the `Version` of the
   * Factur-X XMP metadata (`1.0` by default), `description` the description of the attached XML
   * (`Factur-X/ZUGFeRD invoice` by default).
   *
   * @throws InvalidArgumentError for an empty version or description, or an unknown profile
   */
  facturX(xml: string | Uint8Array, options: FacturXOptions = {}): Document {
    const invoice: Invoice = {
      xml: data(xml, 'The invoice XML'),
      profile: options.profile === undefined || options.profile === null
        ? undefined
        : oneOf(options.profile, PROFILES, 'invoice profile', 'profiles'),
      version: optionalString(options.version, 'The invoice version'),
      description: optionalString(options.description, 'The invoice description'),
    };
    for (const field of ['version', 'description'] as const) {
      const value = invoice[field];
      if (value !== undefined && blank(value)) {
        throw InvalidArgumentError.emptyInvoiceField(field);
      }
    }

    return this.#with({ invoice });
  }

  /**
   * Protects the PDF with passwords, encrypted with AES-256 as PDF 2.0 defines it. The user
   * password is needed to open the PDF; without one, it opens without a password but with only the
   * permissions given. The owner password lifts those restrictions; without one, a random password
   * nobody knows is used. The permissions are what the reader may do without the owner password:
   * everything if left out, nothing beyond reading if empty. Passwords are prepared with SASLprep,
   * as PDF 2.0 requires, so that they open the PDF however their characters were typed; one with a
   * character SASLprep forbids (such as a control character) fails to render. The bytes of an
   * encrypted PDF differ from run to run. PDF/A and Factur-X cannot be encrypted: rendering them
   * fails with a {@link RenderError}. An accessible PDF can; assistive technology may always
   * extract its text.
   *
   * @throws InvalidArgumentError without a password, or for an unknown permission
   */
  encrypt(options: EncryptOptions = {}): Document {
    const userPassword = optionalString(options.userPassword, 'The user password');
    const ownerPassword = optionalString(options.ownerPassword, 'The owner password');
    if ((userPassword ?? '') === '' && (ownerPassword ?? '') === '') {
      throw InvalidArgumentError.noPassword();
    }
    const encryption: Header = {};
    // An empty password goes as it is, as in PHP; the worker takes it as none.
    if (userPassword !== undefined) {
      encryption['userPassword'] = userPassword;
    }
    if (ownerPassword !== undefined) {
      encryption['ownerPassword'] = ownerPassword;
    }
    const permissions: unknown = options.permissions;
    if (permissions !== undefined && permissions !== null) {
      if (!Array.isArray(permissions)) {
        throw new TypeError(`The permissions must be an array, or null, not ${typeName(permissions)}.`);
      }
      encryption['permissions'] = permissions.map((permission: unknown) => oneOf(permission, PERMISSIONS, 'permission', 'permissions'));
    }

    return this.#with({ encryption });
  }

  /**
   * How a viewer shows the PDF when it opens it: what it shows beside the pages, how it lays the
   * pages out, the zoom (`fit-page`, `fit-width` or a number of percent, 100 for the actual size),
   * the page it opens at (from 1), and whether it sizes its window to the page and centers it on
   * the screen. What is left out is up to the viewer; a call without options leaves all of it to
   * the viewer again. Viewers follow these wishes to different degrees: browsers ignore most of
   * them. PDF/A-1b lacks the page modes `attachments` and `layers` and the page layouts
   * `two-page-left` and `two-page-right`; those, and a page the document does not have, are left
   * out with a `pdf.view-ignored` warning.
   *
   * @throws InvalidArgumentError for a zoom that is not above 0, a page below 1, or an unknown
   *   page mode or page layout
   */
  initialView(options: InitialViewOptions = {}): Document {
    const view: Header = {};
    if (options.pageMode !== undefined && options.pageMode !== null) {
      view['pageMode'] = oneOf(options.pageMode, PAGE_MODES, 'page mode', 'page modes');
    }
    if (options.pageLayout !== undefined && options.pageLayout !== null) {
      view['pageLayout'] = oneOf(options.pageLayout, PAGE_LAYOUTS, 'page layout', 'page layouts');
    }
    const zoom: unknown = options.zoom;
    if (zoom !== undefined && zoom !== null) {
      if (typeof zoom === 'number') {
        if (!(zoom > 0 && Number.isFinite(zoom))) {
          throw InvalidArgumentError.invalidZoom(zoom);
        }
        view['zoom'] = zoom;
      } else if (typeof zoom === 'string' && (ZOOMS as readonly string[]).includes(zoom.toLowerCase())) {
        view['zoom'] = zoom.toLowerCase();
      } else {
        throw InvalidArgumentError.invalidZoom(zoom);
      }
    }
    const page: unknown = options.page;
    if (page !== undefined && page !== null) {
      if (typeof page !== 'number' || !Number.isInteger(page)) {
        throw new TypeError(`The page to open at must be a whole number, not ${typeof page === 'number' ? page : typeName(page)}.`);
      }
      if (page < 1) {
        throw InvalidArgumentError.invalidPage(page);
      }
      view['page'] = page;
    }
    if (flag(options.fitWindow ?? false, 'fitWindow')) {
      view['fitWindow'] = true;
    }
    if (flag(options.centerWindow ?? false, 'centerWindow')) {
      view['centerWindow'] = true;
    }

    return this.#with({ view });
  }

  /**
   * The creation date written into the PDF (now by default), in UTC to the second. A fixed date
   * makes the output reproducible.
   *
   * @throws InvalidArgumentError for an invalid Date
   */
  created(date: Date): Document {
    return this.#with({ created: utc(date, 'created', 'The creation date') });
  }

  /**
   * Signs the PDF digitally (PAdES), with the key and what the signature says of `signature`. An
   * encrypted PDF (see {@link Document.encrypt}) is signed with its file key: the signature's
   * update is encrypted as the rest of the file is. The callbacks of the signature are asked
   * while the document renders; one that throws ends the render with its error, and the worker,
   * which waits for the answer, is stopped (the next request starts a new one).
   */
  sign(signature: Signature): Document {
    if (!(signature instanceof Signature)) {
      throw new TypeError(`sign() takes a Signature, not ${typeName(signature)}.`);
    }

    return this.#with({ signing: signature });
  }

  /**
   * Fails with a {@link RenderError} when the document has diagnostics (CSS that is ignored,
   * resources that are missing), instead of returning the PDF.
   */
  strict(strict = true): Document {
    return this.#with({ strict: flag(strict, 'strict()') });
  }

  /**
   * Reports where the elements with an `id` ended up, in `Pdf.layout()`: their pages and boxes,
   * and the rows of their tables. Off by default, as it takes a little time.
   */
  reportLayout(reportLayout = true): Document {
    return this.#with({ reportLayout: flag(reportLayout, 'reportLayout()') });
  }

  /**
   * Renders the document with `engine`, or with the shared engine of `Fagus.engine()`. The
   * signal cancels the render: one that waits for its turn never starts, and one that runs stops
   * the worker, which the next document replaces.
   *
   * @throws RenderError when the document cannot be rendered, or has diagnostics in strict mode
   * @throws EngineError when the engine cannot be started or stops, or the binary ignored
   *   encryption, the signature or forms, being older than them
   */
  async render(engine?: Engine, options: RenderOptions = {}): Promise<Pdf> {
    if (engine !== undefined && !(engine instanceof Engine)) {
      throw new TypeError(`render() takes an Engine, or undefined for the shared one, not ${typeName(engine)}.`);
    }
    const [header, blobs] = this.request(0);
    const reply = await (engine ?? sharedEngine()).exchange('R', header, blobs, {
      onMessage: (message) => this.#answer(message),
      signal: options.signal,
    });
    // A binary older than encryption ignores the passwords: never hand out such a PDF as
    // protected. Nor one without the signature as signed, nor one with the controls printed as
    // fields.
    if (header['encryption'] !== undefined && reply.header['encrypted'] !== true) {
      throw EngineError.withoutEncryption();
    }
    if (header['signature'] !== undefined && reply.header['signed'] !== true) {
      throw EngineError.withoutSignature();
    }
    if (header['forms'] === true && reply.header['forms'] !== true) {
      throw EngineError.withoutForms();
    }
    const pdf = Pdf.fromReply(reply.header, reply.blobs[0] ?? new Uint8Array());
    if (this.#state.strict && pdf.diagnostics.length > 0) {
      throw RenderError.strict(pdf.diagnostics);
    }

    return pdf;
  }

  /**
   * Renders the document and writes the PDF to `path`. Resolves with the PDF, whose pages and
   * diagnostics can still be read.
   *
   * @throws InvalidArgumentError for an empty path, before anything is rendered
   */
  async save(path: string, engine?: Engine, options: RenderOptions = {}): Promise<Pdf> {
    filePath(path, 'The path to save the PDF to');
    const pdf = await this.render(engine, options);
    await pdf.save(path);

    return pdf;
  }

  /**
   * The render request of the worker protocol: its header and data blocks, exactly as the PHP
   * package builds them.
   *
   * @internal
   */
  request(id: number): [Header, Uint8Array[]] {
    const state = this.#state;
    const blobs: Uint8Array[] = [state.html];
    const add = (data: Uint8Array): number => blobs.push(data) - 1;
    const ask = state.resolver !== undefined || state.manyResolver !== undefined;
    const header: Header = { id, html: 0, ask };
    if (ask) {
      // The engine may ask for many resources at once (`Q`); a binary older than that asks for
      // one after the other.
      header['askMany'] = true;
    }
    if (state.xhtml) {
      header['xhtml'] = true;
    }
    if (state.base !== undefined) {
      header['base'] = state.base;
    }
    if (state.root !== undefined) {
      header['root'] = state.root;
    }
    if (state.stylesheets.length > 0) {
      header['stylesheets'] = state.stylesheets.map(({ name, css }) => ({ name, blob: add(css) }));
    }
    if (state.resources.size > 0) {
      header['resources'] = [...state.resources].map(([url, data]) => ({ url, blob: add(data) }));
    }
    if (state.conformance !== undefined) {
      header['conformance'] = state.conformance;
    }
    header['tagged'] = state.tagged;
    if (state.accessible) {
      header['accessible'] = true;
    }
    if (state.forms) {
      header['forms'] = true;
    }
    if (state.imageQuality !== undefined) {
      header['imageQuality'] = state.imageQuality;
    }
    if (state.attachments.length > 0) {
      header['attachments'] = state.attachments.map(({ name, data, mime, relationship, description }) => (
        { name, mime, relationship, description, blob: add(data) }
      ));
    }
    if (state.invoice !== undefined) {
      const { xml, profile, version, description } = state.invoice;
      const facturX: Header = { blob: add(xml) };
      if (profile !== undefined) {
        facturX['profile'] = profile;
      }
      if (version !== undefined) {
        facturX['version'] = version;
      }
      if (description !== undefined) {
        facturX['description'] = description;
      }
      header['facturX'] = facturX;
    }
    if (state.reportLayout) {
      header['layout'] = true;
    }
    if (state.encryption !== undefined) {
      header['encryption'] = structuredClone(state.encryption);
    }
    if (state.view !== undefined && Object.keys(state.view).length > 0) {
      header['view'] = { ...state.view };
    }
    if (state.created !== undefined) {
      header['created'] = state.created;
    }
    if (state.signing !== undefined) {
      header['signature'] = state.signing.header(add);
    }

    return [header, blobs];
  }

  /**
   * Answers what the worker asks while it renders: one resource (`?`), many (`Q`), or what a
   * signature needs (`S`, `T`, `V`). Undefined for anything else, which stops the worker.
   */
  async #answer(message: Frame): Promise<Reply | undefined> {
    switch (message.kind) {
      case '?': {
        const [data] = await this.#resolveAll([String(message.header['url'] ?? '')]);

        return data === undefined ? { kind: 'r', header: { found: false } } : { kind: 'r', header: { found: true }, blobs: [data] };
      }
      case 'Q': {
        const urls = message.header['urls'];
        const resources = await this.#resolveAll(Array.isArray(urls) ? urls.filter((url) => typeof url === 'string') : []);

        return {
          kind: 'q',
          header: { found: resources.map((resource) => resource !== undefined) },
          blobs: resources.filter((resource) => resource !== undefined),
        };
      }
      case 'S':
      case 'T':
      case 'V':
        return this.#state.signing?.answer(message);
      default:
        return undefined;
    }
  }

  /**
   * The data of the resources the engine asks for at once, in the order of the URLs; undefined
   * for one that is not found. A resolver for one URL is called for all of them before any answer
   * is awaited, in the order of the URLs.
   */
  async #resolveAll(urls: readonly string[]): Promise<(Uint8Array | undefined)[]> {
    const { resolver, manyResolver } = this.#state;
    if (urls.length === 0) {
      return [];
    }
    if (manyResolver !== undefined) {
      const answers: unknown = await manyResolver([...urls]);
      const lookup = lookupOf(answers);

      return urls.map((url) => resolved(lookup(url), 'resolveMany', url));
    }
    if (resolver !== undefined) {
      const asked = new Map<string, Promise<Uint8Array | undefined>>();
      for (const url of urls) {
        if (!asked.has(url)) {
          asked.set(url, (async () => resolved(await resolver(url), 'resolver', url))());
        }
      }

      return Promise.all(urls.map((url) => asked.get(url)));
    }

    return urls.map(() => undefined);
  }

  #with(changes: Partial<State>): Document {
    return new Document({ ...this.#state, ...changes });
  }
}

/** Whether a string is empty after what PHP's trim() takes away, as the PHP package checks. */
function blank(value: string): boolean {
  return /^[ \t\n\r\0\x0B]*$/.test(value);
}

/** Reads the answer of `resolveMany()` by URL: a Map, or an object with the URLs as keys. */
function lookupOf(answers: unknown): (url: string) => unknown {
  if (answers instanceof Map) {
    return (url) => answers.get(url);
  }
  if (typeof answers === 'object' && answers !== null && !Array.isArray(answers)) {
    return (url) => (Object.hasOwn(answers, url) ? (answers as Record<string, unknown>)[url] : undefined);
  }
  throw new TypeError(`The callback of resolveMany() must return the data by URL, in a Map or an object, ${typeName(answers)} returned.`);
}

/** What a resolver answered for `url`: its data, or undefined when it does not have it. */
function resolved(value: unknown, callback: string, url: string): Uint8Array | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'string') {
    return Buffer.from(value, 'utf8');
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  throw new TypeError(`The callback of ${callback}() must return the data of \`${url}\` as a string or a Uint8Array, ${typeName(value)} returned.`);
}
