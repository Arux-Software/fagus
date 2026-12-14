/**
 * How serious a diagnostic is: `info` and `warning` leave the PDF as the document asks, `error`
 * means that part of it is missing or was replaced.
 */
export type Severity = 'info' | 'warning' | 'error';

const SEVERITIES: readonly string[] = ['info', 'warning', 'error'];

/**
 * A message about the document: CSS that was ignored, a resource that could not be loaded.
 */
export class Diagnostic {
  readonly severity: Severity;

  /** A stable code, e.g. `css.unknown-property`. */
  readonly code: string;

  readonly message: string;

  /** The file or source the message refers to, e.g. `<style> 1`. */
  readonly source: string;

  /** 1-based, 0 if unknown. */
  readonly line: number;

  /** 1-based, 0 if unknown. */
  readonly column: number;

  constructor(severity: Severity, code: string, message: string, source: string, line = 0, column = 0) {
    this.severity = severity;
    this.code = code;
    this.message = message;
    this.source = source;
    this.line = line;
    this.column = column;
  }

  /**
   * A diagnostic as the worker sends it. Fields it lacks or that have another type take their
   * defaults, so that a newer worker's diagnostics still read.
   *
   * @internal
   */
  static fromJson(data: unknown): Diagnostic {
    const fields = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
    const text = (value: unknown): string => (typeof value === 'string' ? value : '');
    const number = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) ? value : 0);
    const severity = SEVERITIES.includes(text(fields['severity'])) ? (fields['severity'] as Severity) : 'warning';

    return new Diagnostic(
      severity,
      text(fields['code']),
      text(fields['message']),
      text(fields['source']),
      number(fields['line']),
      number(fields['column']),
    );
  }

  /**
   * The diagnostics of a worker's answer, an empty list if it has none.
   *
   * @internal
   */
  static listFromJson(data: unknown): Diagnostic[] {
    return Array.isArray(data) ? data.map((item) => Diagnostic.fromJson(item)) : [];
  }

  toString(): string {
    const position = this.line > 0 ? `:${this.line}${this.column > 0 ? `:${this.column}` : ''}` : '';

    return `${this.source}${position}: ${this.severity}[${this.code}]: ${this.message}`;
  }
}
