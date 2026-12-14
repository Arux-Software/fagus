/**
 * The row group a table row is in: `header` (`<thead>`), `body` (`<tbody>`, or rows outside any
 * row group) or `footer` (`<tfoot>`).
 */
export type LayoutSection = 'header' | 'body' | 'footer';

const SECTIONS: readonly string[] = ['header', 'body', 'footer'];

/**
 * Where the elements with an `id` ended up on the pages of a rendered PDF, in PDF points from the
 * top left corner of each page. Rendered with `Document.reportLayout()`.
 */
export class Layout {
  /** The pages, in order. */
  readonly pages: readonly LayoutPage[];

  /** The elements with an `id`, in document order. */
  readonly elements: readonly LayoutElement[];

  constructor(pages: readonly LayoutPage[], elements: readonly LayoutElement[]) {
    this.pages = pages;
    this.elements = elements;
  }

  /**
   * The layout as the worker reports it. Fields it lacks or that have another type take their
   * defaults, so that a newer worker's layout still reads.
   *
   * @internal
   */
  static fromJson(data: unknown): Layout {
    const fields = record(data);

    return new Layout(
      list(fields['pages']).map((page, index) => {
        const size = record(page);

        return new LayoutPage(index + 1, number(size['width']), number(size['height']));
      }),
      list(fields['elements']).map((element) => LayoutElement.fromJson(element)),
    );
  }

  /** The first element with the `id`, or undefined if there is none. */
  element(id: string): LayoutElement | undefined {
    return this.elements.find((element) => element.id === id);
  }

  /** A page by its number, from 1. */
  page(number: number): LayoutPage | undefined {
    return Number.isInteger(number) && number >= 1 ? this.pages[number - 1] : undefined;
  }
}

/**
 * The size of a page in points: that of its page box, without bleed and printer's marks.
 */
export class LayoutPage {
  /** From 1. */
  readonly number: number;
  readonly width: number;
  readonly height: number;

  constructor(number: number, width: number, height: number) {
    this.number = number;
    this.width = width;
    this.height = height;
  }
}

/**
 * The border box of an element, or of a table row, on one page, in points from the top left
 * corner of the page.
 */
export class LayoutBox {
  /** The number of the page, from 1. */
  readonly page: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;

  constructor(page: number, x: number, y: number, width: number, height: number) {
    this.page = page;
    this.x = x;
    this.y = y;
    this.width = width;
    this.height = height;
  }

  /** @internal */
  static fromJson(data: unknown): LayoutBox {
    const fields = record(data);

    return new LayoutBox(
      Math.trunc(number(fields['page'])),
      number(fields['x']),
      number(fields['y']),
      number(fields['width']),
      number(fields['height']),
    );
  }

  /** How far below the top of the page the box ends, in points. */
  bottom(): number {
    return this.y + this.height;
  }

  /** How far right of the left edge of the page the box ends, in points. */
  right(): number {
    return this.x + this.width;
  }
}

/**
 * An element with an `id` and the boxes it got: one for each page it is on and, for inline
 * elements, for each line. An element that is not rendered (`display: none`) has none.
 */
export class LayoutElement {
  readonly id: string;

  /** Its tag name, e.g. `td`. */
  readonly tag: string;

  /** In page order. */
  readonly boxes: readonly LayoutBox[];

  /** The rows of a table, in document order; empty for other elements. */
  readonly rows: readonly LayoutRow[];

  constructor(id: string, tag: string, boxes: readonly LayoutBox[], rows: readonly LayoutRow[] = []) {
    this.id = id;
    this.tag = tag;
    this.boxes = boxes;
    this.rows = rows;
  }

  /** @internal */
  static fromJson(data: unknown): LayoutElement {
    const fields = record(data);

    return new LayoutElement(
      text(fields['id']),
      text(fields['tag']),
      list(fields['boxes']).map((box) => LayoutBox.fromJson(box)),
      list(fields['rows']).map((row) => LayoutRow.fromJson(row)),
    );
  }

  /** The numbers of the pages the element is on, in order. */
  pages(): number[] {
    return pagesOf(this.boxes);
  }

  /** The number of the first page the element is on, or undefined if it has no box. */
  firstPage(): number | undefined {
    return this.boxes[0]?.page;
  }

  /** The number of the last page the element is on, or undefined if it has no box. */
  lastPage(): number | undefined {
    return this.boxes.at(-1)?.page;
  }

  /** The rows of a table that are on page `page`. */
  rowsOnPage(page: number): LayoutRow[] {
    return this.rows.filter((row) => row.pages().includes(page));
  }
}

/**
 * A row of a table (`<tr>`) and the boxes it got: one on each page it is on.
 */
export class LayoutRow {
  readonly section: LayoutSection;

  /** Its place among the rows of its section in the table, from 0. */
  readonly index: number;

  /** Its `id`, if it has one. */
  readonly id: string | undefined;

  readonly boxes: readonly LayoutBox[];

  constructor(section: LayoutSection, index: number, id: string | undefined, boxes: readonly LayoutBox[]) {
    this.section = section;
    this.index = index;
    this.id = id;
    this.boxes = boxes;
  }

  /** @internal */
  static fromJson(data: unknown): LayoutRow {
    const fields = record(data);
    const section = text(fields['section']);
    const id = fields['id'];

    return new LayoutRow(
      SECTIONS.includes(section) ? (section as LayoutSection) : 'body',
      Math.trunc(number(fields['index'])),
      id === undefined || id === null ? undefined : String(id),
      list(fields['boxes']).map((box) => LayoutBox.fromJson(box)),
    );
  }

  /**
   * The numbers of the pages the row is on, in order: two or more for a row that breaks, or a
   * header row that repeats.
   */
  pages(): number[] {
    return pagesOf(this.boxes);
  }
}

/** The pages of boxes in page order, each once. */
function pagesOf(boxes: readonly LayoutBox[]): number[] {
  const pages: number[] = [];
  for (const box of boxes) {
    if (pages.at(-1) !== box.page) {
      pages.push(box.page);
    }
  }

  return pages;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
