import { readFileSync } from 'node:fs';
import { inspect, type InspectOptions } from 'node:util';
import type { Reply } from './engine.ts';
import { EngineError, InvalidArgumentError, typeName } from './errors.ts';
import { bytes, callback, data, oneOf, string, utc } from './internal/arguments.ts';
import { own, type Frame, type Header } from './internal/channel.ts';

/**
 * The algorithm a signer callback signs with, which follows from the signer's certificate: RSA
 * with PKCS#1 v1.5, or ECDSA on the curve P-256, each over a SHA-256 digest.
 */
export type SignatureAlgorithm = 'RSA-SHA256' | 'ECDSA-P256-SHA256';

/**
 * What a certified PDF still allows after its certification signature (DocMDP): `no-changes`,
 * `fill-forms` (filling in forms and signing) or `annotate` (also adding or changing comments).
 * Changes beyond them make readers report the certification as broken; validation data and
 * document timestamps may always be added.
 */
export type Certification = 'no-changes' | 'fill-forms' | 'annotate';

/**
 * Signs a digest with a key that Fagus does not hold: it gets the SHA-256 digest (32 bytes) and
 * the algorithm, and returns the signature of that digest as it is, without hashing it again: for
 * RSA the PKCS#1 v1.5 signature, for ECDSA the DER signature or the 64 bytes of r and s. It may
 * answer with a promise.
 */
export type Signer = (digest: Uint8Array, algorithm: SignatureAlgorithm) => Uint8Array | PromiseLike<Uint8Array>;

/**
 * Asks a time-stamping authority: it gets the SHA-256 digest (32 bytes) to timestamp and returns
 * the authority's answer (RFC 3161), the timestamp token or the whole response. It may answer
 * with a promise.
 */
export type Timestamper = (digest: Uint8Array) => Uint8Array | PromiseLike<Uint8Array>;

/**
 * Asks for the revocation status of one certificate: it gets the {@link RevocationRequest} and
 * returns what the OCSP responder or the CRL distribution point answered, OCSP responses and
 * certificate revocation lists (DER), any number of each, and certificates the check needs; none
 * where the status cannot be had. It may answer with a promise.
 */
export type RevocationResolver = (request: RevocationRequest) => Iterable<Uint8Array> | PromiseLike<Iterable<Uint8Array>>;

/**
 * An area of a page, for a visible signature: the number of the page (from 1), and the area in
 * points from the top left corner of the page, as {@link LayoutBox} gives the boxes of elements
 * (a LayoutBox can be given as it is).
 */
export interface SignatureArea {
  readonly page: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const CERTIFICATIONS: readonly Certification[] = ['no-changes', 'fill-forms', 'annotate'];

/**
 * What the revocation status of one certificate of a signature is asked with, for
 * {@link Signature.revocation}: the certificate, its issuer's certificate, where to ask, and the
 * OCSP request to send.
 */
export class RevocationRequest {
  /** The certificate (DER). */
  readonly certificate: Uint8Array;

  /** The certificate of its issuer (DER). */
  readonly issuer: Uint8Array;

  /**
   * The OCSP responders the certificate names: POST {@link RevocationRequest.ocspRequest} to them
   * with the content type `application/ocsp-request`.
   */
  readonly ocspUrls: readonly string[];

  /** The certificate revocation lists the certificate names, to GET. */
  readonly crlUrls: readonly string[];

  /** The OCSP request for the certificate (DER). */
  readonly ocspRequest: Uint8Array;

  constructor(certificate: Uint8Array, issuer: Uint8Array, ocspUrls: readonly string[], crlUrls: readonly string[], ocspRequest: Uint8Array) {
    this.certificate = certificate;
    this.issuer = issuer;
    this.ocspUrls = ocspUrls;
    this.crlUrls = crlUrls;
    this.ocspRequest = ocspRequest;
  }
}

interface State {
  /** The PKCS#12 file and its password, or undefined for a signer callback. */
  readonly pkcs12: { readonly data: Uint8Array; readonly password: string } | undefined;
  readonly certificates: readonly Uint8Array[];
  readonly signer: Signer | undefined;
  readonly name: string | undefined;
  readonly reason: string | undefined;
  readonly location: string | undefined;
  readonly contactInfo: string | undefined;
  /** As the header has it, in UTC. */
  readonly time: string | undefined;
  readonly certification: Certification | undefined;
  readonly element: string | undefined;
  readonly area: SignatureArea | undefined;
  readonly timestamper: Timestamper | undefined;
  readonly revocation: RevocationResolver | undefined;
  readonly archiveTimestamp: boolean;
}

/**
 * A digital signature of the PDF (PAdES): the key that signs, and what the signature says. Every
 * method returns a changed copy; the signature itself never changes.
 *
 *     const signature = Signature.fromPkcs12('signing.p12', password).reason('Rechnung').location('Berlin');
 *     await Fagus.html(html).pdfA('3b').sign(signature).save('invoice.pdf');
 *
 * Neither `util.inspect()` (and so `console.log()`) nor `JSON.stringify()` shows the key or its
 * password.
 */
export class Signature {
  /** The name of the algorithm of RSA keys, as the signer callback gets it. */
  static readonly RSA_SHA256 = 'RSA-SHA256';

  /** The name of the algorithm of ECDSA keys on the curve P-256, as the signer callback gets it. */
  static readonly ECDSA_P256_SHA256 = 'ECDSA-P256-SHA256';

  readonly #state: State;

  private constructor(state: State) {
    this.#state = state;
  }

  /**
   * Signs with the key and certificates of a PKCS#12 file (`.p12`, `.pfx`), RSA or ECDSA on
   * P-256, read now. The file's other certificates go into the signature too. A wrong password
   * makes the render fail with a {@link RenderError}.
   *
   * @throws InvalidArgumentError if the file cannot be read
   */
  static fromPkcs12(path: string, password: string): Signature {
    string(path, 'The path of a PKCS#12 file');
    string(password, 'The password of a PKCS#12 file');
    let file: Uint8Array;
    try {
      file = readFileSync(path);
    } catch {
      throw InvalidArgumentError.pkcs12NotReadable(path);
    }

    return Signature.#of({ data: file, password });
  }

  /**
   * Signs with the key and certificates of a PKCS#12 file given as its bytes, such as one read
   * from a secrets manager or a database, RSA or ECDSA on P-256. The file's other certificates go
   * into the signature too. The bytes are not copied: they must stay as they are until the PDF is
   * signed.
   *
   * @throws InvalidArgumentError for empty data
   */
  static fromPkcs12Data(data: Uint8Array, password: string): Signature {
    const file = bytes(data, 'The PKCS#12 data');
    string(password, 'The password of a PKCS#12 file');
    if (file.byteLength === 0) {
      throw InvalidArgumentError.emptyPkcs12();
    }

    return Signature.#of({ data: file, password });
  }

  /**
   * Signs with a key that Fagus does not hold, such as one in a hardware security module or a key
   * management service. `certificates` are the signer's certificate and then those of its chain,
   * each PEM (a string or its bytes) or DER. The callback gets the SHA-256 digest (32 bytes) to
   * sign and the algorithm ({@link Signature.RSA_SHA256} or {@link Signature.ECDSA_P256_SHA256})
   * and returns the signature of that digest: for RSA the PKCS#1 v1.5 signature, for ECDSA the DER
   * signature or the 64 bytes of r and s. Fagus checks it against the certificate.
   *
   * @throws InvalidArgumentError without certificates
   */
  static withSigner(certificates: Iterable<Uint8Array | string>, signer: Signer): Signature {
    if (typeof certificates === 'string' || certificates instanceof Uint8Array || typeof (certificates as Partial<Iterable<unknown>> | null)?.[Symbol.iterator] !== 'function') {
      throw new TypeError(`The certificates must be an array, not ${typeName(certificates)}.`);
    }
    const certificateData = [...certificates].map((certificate) => data(certificate, 'A certificate'));
    callback(signer, 'withSigner()');
    if (certificateData.length === 0) {
      throw InvalidArgumentError.noCertificate();
    }

    return new Signature({ ...Signature.#empty(), certificates: certificateData, signer });
  }

  static #of(pkcs12: State['pkcs12']): Signature {
    return new Signature({ ...Signature.#empty(), pkcs12 });
  }

  static #empty(): State {
    return {
      pkcs12: undefined,
      certificates: [],
      signer: undefined,
      name: undefined,
      reason: undefined,
      location: undefined,
      contactInfo: undefined,
      time: undefined,
      certification: undefined,
      element: undefined,
      area: undefined,
      timestamper: undefined,
      revocation: undefined,
      archiveTimestamp: false,
    };
  }

  /**
   * The name of the signer, as the signature shows it; readers show the name in the certificate
   * otherwise.
   */
  name(name: string): Signature {
    return this.#with({ name: string(name, 'The name of the signer') });
  }

  /** Why the document is signed. */
  reason(reason: string): Signature {
    return this.#with({ reason: string(reason, 'The reason of a signature') });
  }

  /** Where the document is signed. */
  location(location: string): Signature {
    return this.#with({ location: string(location, 'The location of a signature') });
  }

  /** How to reach the signer. */
  contactInfo(contactInfo: string): Signature {
    return this.#with({ contactInfo: string(contactInfo, 'The contact info of a signature') });
  }

  /**
   * The time of signing, in UTC to the second; the creation date of the document by default.
   *
   * @throws InvalidArgumentError for an invalid Date
   */
  time(time: Date): Signature {
    return this.#with({ time: utc(time, 'time', 'The time of signing') });
  }

  /**
   * Makes the signature a certification signature (DocMDP): the author's signature, which says
   * what later changes the document allows: `no-changes`, `fill-forms` or `annotate`, in any
   * case. It must be the PDF's first signature.
   *
   * @throws InvalidArgumentError for another value
   */
  certify(certification: Certification): Signature {
    return this.#with({ certification: oneOf(certification, CERTIFICATIONS, 'certification', 'certifications') });
  }

  /**
   * Makes the signature visible in the box of the element with this `id`: what the element's
   * content paints becomes the appearance of the signature field, while its background and border
   * stay on the page. Rendering fails if the document has no such element or it is not rendered;
   * a finished PDF ({@link Sign}) refuses it, as it has no HTML to find the element in.
   */
  visibleOn(id: string): Signature {
    return this.#with({ element: string(id, 'The id of the element of a signature'), area: undefined });
  }

  /**
   * Makes the signature visible in an area of a page, which shows what the page has there: the
   * number of the page (from 1), and the area in points from the top left corner of the page, as
   * {@link LayoutBox} gives the boxes of elements.
   *
   *     signature.visibleAt({ page: 1, x: 380, y: 760, width: 180, height: 50 })
   *
   * @throws InvalidArgumentError for a page below 1 or an empty area
   */
  visibleAt(area: SignatureArea): Signature {
    if (typeof area !== 'object' || area === null) {
      throw new TypeError(`visibleAt() takes an area with page, x, y, width and height, not ${typeName(area)}.`);
    }
    const { page, x, y, width, height } = area;
    if (typeof page !== 'number' || !Number.isInteger(page)) {
      throw new TypeError(`The page of a signature must be a whole number, not ${typeof page === 'number' ? page : typeName(page)}.`);
    }
    for (const [field, value] of Object.entries({ x, y, width, height })) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new TypeError(`The ${field} of a signature must be a finite number, not ${typeof value === 'number' ? value : typeName(value)}.`);
      }
    }
    if (page < 1 || width <= 0 || height <= 0) {
      throw InvalidArgumentError.invalidArea();
    }

    return this.#with({ area: { page, x, y, width, height }, element: undefined });
  }

  /**
   * Timestamps the signature (PAdES B-T). The callback gets the SHA-256 digest (32 bytes) of the
   * signature and returns the answer of a time-stamping authority (RFC 3161): the timestamp token
   * or the whole response. {@link Signature.timestampRequest} makes the request to send. Should a
   * token need more room than expected, the PDF is signed once more, and the callbacks are asked
   * again.
   *
   *     signature.timestamp(async (digest) => new Uint8Array(await (await fetch('https://freetsa.org/tsr', {
   *       method: 'POST',
   *       headers: { 'Content-Type': 'application/timestamp-query' },
   *       body: Signature.timestampRequest(digest),
   *     })).arrayBuffer()))
   */
  timestamp(timestamper: Timestamper): Signature {
    callback(timestamper, 'timestamp()');

    return this.#with({ timestamper });
  }

  /**
   * Adds the validation data of the signature to the PDF (PAdES B-LT, with
   * {@link Signature.timestamp}): the certificates and their revocation status, so that the
   * signature can be validated without the network, also once the certificates have expired. The
   * callback gets a {@link RevocationRequest} for each certificate of the signature and of its
   * timestamp but the roots, and returns what the OCSP responder or the CRL distribution point
   * answered: OCSP responses and certificate revocation lists (DER), any number of each, or none
   * where the status cannot be had.
   */
  revocation(revocation: RevocationResolver): Signature {
    callback(revocation, 'revocation()');

    return this.#with({ revocation });
  }

  /**
   * Adds a document timestamp after the validation data (PAdES B-LTA), from the callback of
   * {@link Signature.timestamp}. Needs {@link Signature.timestamp} and
   * {@link Signature.revocation}; rendering fails without them.
   */
  archiveTimestamp(): Signature {
    return this.#with({ archiveTimestamp: true });
  }

  /**
   * The RFC 3161 request for a timestamp of a SHA-256 digest, which asks the authority for its
   * certificate too: the body of an HTTP POST to the authority, with the content type
   * `application/timestamp-query`.
   *
   * @throws InvalidArgumentError for a digest that is not 32 bytes long
   */
  static timestampRequest(digest: Uint8Array): Uint8Array {
    if (bytes(digest, 'The digest').byteLength !== 32) {
      throw InvalidArgumentError.digestLength();
    }

    // TimeStampReq: version 1, the message imprint (the algorithm SHA-256 with no parameters and
    // the digest), and certReq true.
    return Buffer.concat([
      Buffer.from('30390201013031300d060960864801650304020105000420', 'hex'),
      digest,
      Buffer.from('0101ff', 'hex'),
    ]);
  }

  /**
   * The `signature` of a render or sign request; `add` adds a data block and returns its index.
   *
   * @internal
   */
  header(add: (data: Uint8Array) => number): Header {
    const state = this.#state;
    const header: Header = state.pkcs12 !== undefined
      ? { pkcs12: add(state.pkcs12.data), password: state.pkcs12.password }
      : { certificates: state.certificates.map((certificate) => add(certificate)) };
    for (const field of ['name', 'reason', 'location', 'contactInfo'] as const) {
      const value = state[field];
      if (value !== undefined) {
        header[field] = value;
      }
    }
    if (state.time !== undefined) {
      header['time'] = state.time;
    }
    if (state.timestamper !== undefined) {
      header['timestamp'] = true;
    }
    if (state.certification !== undefined) {
      header['certify'] = state.certification;
    }
    if (state.element !== undefined) {
      header['element'] = state.element;
    }
    if (state.area !== undefined) {
      header['area'] = { ...state.area };
    }
    if (state.revocation !== undefined) {
      header['revocation'] = true;
    }
    if (state.archiveTimestamp) {
      header['archiveTimestamp'] = true;
    }

    return header;
  }

  /**
   * Answers what the worker asks while it signs: a signature of a digest (`S`), a timestamp
   * (`T`) or the revocation data of a certificate (`V`). What a callback throws, or a callback
   * that is missing or answers with something else than data, rejects, which ends the request
   * and stops the worker, as in the PHP package.
   *
   * @internal
   */
  async answer(message: Frame): Promise<Reply> {
    const state = this.#state;
    // Copies, as a rendered PDF's bytes are: the data blocks of a frame are views into what was
    // read.
    const blobs = message.blobs.map(own);
    switch (message.kind) {
      case 'S': {
        if (state.signer === undefined) {
          throw InvalidArgumentError.noCallback('signer');
        }
        const algorithm = String(message.header['algorithm'] ?? '') as SignatureAlgorithm;
        const signature = await state.signer(blobs[0] ?? Buffer.alloc(0), algorithm);

        return { kind: 's', header: {}, blobs: [returned(signature, 'withSigner()', 'the signature')] };
      }
      case 'T': {
        if (state.timestamper === undefined) {
          throw InvalidArgumentError.noCallback('timestamp');
        }
        const token = await state.timestamper(blobs[0] ?? Buffer.alloc(0));

        return { kind: 't', header: {}, blobs: [returned(token, 'timestamp()', 'the answer of the authority')] };
      }
      case 'V': {
        if (state.revocation === undefined) {
          throw InvalidArgumentError.noCallback('revocation');
        }
        const urls = (list: unknown): string[] => (Array.isArray(list) ? list.map(String) : []);
        const request = new RevocationRequest(
          blobs[0] ?? Buffer.alloc(0),
          blobs[1] ?? Buffer.alloc(0),
          urls(message.header['ocspUrls']),
          urls(message.header['crlUrls']),
          blobs[2] ?? Buffer.alloc(0),
        );
        const answers: unknown = await state.revocation(request);
        if (typeof answers !== 'object' || answers === null || typeof (answers as Partial<Iterable<unknown>>)[Symbol.iterator] !== 'function') {
          throw new TypeError(`The callback of revocation() must return the revocation data as an array of Uint8Arrays, ${typeName(answers)} returned.`);
        }

        return { kind: 'v', header: {}, blobs: [...(answers as Iterable<unknown>)].map((answer) => returned(answer, 'revocation()', 'the revocation data')) };
      }
      default:
        throw EngineError.unexpected(message.kind);
    }
  }

  /**
   * What the signature is, without the key or its password, for `util.inspect()` and
   * `console.log()`, as `__debugInfo()` in PHP.
   *
   * @internal
   */
  [inspect.custom](depth: number, options: InspectOptions): string {
    const state = this.#state;
    const shown = {
      source: state.pkcs12 !== undefined ? 'pkcs12' : 'signer',
      certificates: state.certificates.length,
      name: state.name,
      reason: state.reason,
      location: state.location,
      contactInfo: state.contactInfo,
      time: state.time,
      timestamped: state.timestamper !== undefined,
      certification: state.certification,
      element: state.element,
      area: state.area,
      revocation: state.revocation !== undefined,
      archiveTimestamp: state.archiveTimestamp,
    };

    return depth < 0 ? '[Signature]' : `Signature ${inspect(shown, options)}`;
  }

  #with(changes: Partial<State>): Signature {
    return new Signature({ ...this.#state, ...changes });
  }
}

/** What a callback returned as data, or a TypeError that says what it should have. */
function returned(value: unknown, callback: string, what: string): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }
  throw new TypeError(`The callback of ${callback} must return ${what} as a Uint8Array, ${typeName(value)} returned.`);
}
