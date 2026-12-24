import { Point } from '../../core/geometry';
import { Matrix, readPath, SubPath } from './svg-path';

export interface SvgFile {
  name: string;
  content: string;
}

/** Rings filled as one, with their rule. */
interface Filled {
  rings: Point[][];
  evenodd: boolean;
}

/** What Python joins into one drawing: tools/label_editor/tracing.py. */
export interface SvgShape {
  paths: SubPath[];
  evenodd: boolean;
  /** Is the fill printed, or is it white? null if there is none. */
  fill: boolean | null;
  line: { ink: boolean; width: number; cap: string; join: string; limit: number } | null;
  /** It is only seen inside all of these. */
  clips: Filled[][];
}

export interface SvgDrawing {
  shapes: SvgShape[];
  /** mm per unit, or 0 if the file does not say its real size. */
  mm: number;
  /** What was left out or changed, to tell the user. */
  notes: string[];
}

const SHAPES = 'path,rect,circle,ellipse,line,polyline,polygon';
/** What is inside is only seen where something uses it. */
const HIDDEN = 'defs,clipPath,mask,symbol,pattern,marker';
const REAL_SIZE = /^\s*[\d.]+(e[+-]?\d+)?(mm|cm|in|pt|pc|q)\s*$/i;
const MM_PER_PIXEL = 25.4 / 96;
const FRAME_PX = 1000;
const MOST_ELEMENTS = 20000;
const MOST_POINTS = 300000;
const LIGHTEST_INK = 235;
const TOO_MUCH = 'That drawing has too much detail for a silkscreen. Simplify it in the program you made it with.';

/** Reads the file in a frame of its own: it cannot run code, load anything or change how this page looks. */
export async function readSvg(content: string): Promise<SvgDrawing> {
  const source = new DOMParser().parseFromString(withNamespaces(content), 'image/svg+xml').documentElement;
  if (!(source instanceof SVGSVGElement) || source.querySelector('parsererror')) throw new Error('That file is not a valid SVG.');
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = `position:fixed;left:-${2 * FRAME_PX}px;top:0;width:${FRAME_PX}px;height:${FRAME_PX}px;border:0`;
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><body style="margin:0">`;
  try {
    await new Promise((resolve) => {
      frame.addEventListener('load', resolve, { once: true });
      document.body.append(frame);
    });
    const page = frame.contentDocument!;
    for (const element of source.querySelectorAll('script,foreignObject')) element.remove();
    const svg = page.importNode(source, true) as unknown as SVGSVGElement;
    const mm = REAL_SIZE.test(svg.getAttribute('width') ?? '') ? MM_PER_PIXEL : 0;
    if (!mm && svg.hasAttribute('viewBox')) {
      svg.setAttribute('width', `${FRAME_PX}`);
      svg.setAttribute('height', `${FRAME_PX}`);
      svg.removeAttribute('preserveAspectRatio');
    }
    page.body.append(svg);
    return { ...new Reader(svg, frame.contentWindow!).read(), mm };
  } finally {
    frame.remove();
  }
}

/** The code copied from a web page does not have them. */
function withNamespaces(content: string): string {
  return content.replace(/<svg\b[^>]*/, (tag) => {
    const own = /\sxmlns\s*=/.test(tag) ? '' : ' xmlns="http://www.w3.org/2000/svg"';
    const links = /xlink:/.test(content) && !/xmlns:xlink/.test(content) ? ' xmlns:xlink="http://www.w3.org/1999/xlink"' : '';
    return `<svg${own}${links}${tag.slice(4)}`;
  });
}

class Reader {
  private readonly tolerance: number;
  private readonly left = { texts: false, images: false, gradients: false, effects: false, dashes: false, markers: false };
  private readonly inks = new Set<string>();
  private points = 0;

  constructor(
    private readonly svg: SVGSVGElement,
    private readonly view: Window,
  ) {
    const { width, height } = svg.getBoundingClientRect();
    this.tolerance = (Math.max(width, height) || FRAME_PX) / 20000;
  }

  read(): { shapes: SvgShape[]; notes: string[] } {
    this.expandUses();
    if (this.svg.getElementsByTagName('*').length > MOST_ELEMENTS) throw new Error(TOO_MUCH);
    const shapes = [...this.svg.querySelectorAll<SVGGraphicsElement>(SHAPES)].flatMap((element) => this.readShape(element));
    for (const element of this.svg.querySelectorAll('text,image')) {
      if (element.closest(HIDDEN) || !this.isSeen(element)) continue;
      if (element.localName === 'image') this.left.images = true;
      else if (element.textContent!.trim()) this.left.texts = true;
    }
    if (!shapes.length) {
      throw new Error(
        this.left.texts || this.left.images
          ? 'That file only has texts or images. Convert the texts to paths in the program you made it with.'
          : 'That file has nothing to print.',
      );
    }
    return { shapes, notes: this.notes() };
  }

  private notes(): string[] {
    const { left } = this;
    return [
      left.texts ? 'Its texts were left out. Convert them to paths in the program you made it with, or write them here.' : '',
      left.images ? 'Its images were left out: only shapes can be printed.' : '',
      this.inks.size > 1 ? 'It has several colors and all of them print the same, so shapes that touch look like one.' : '',
      left.gradients ? 'Its gradients and patterns print as a plain fill.' : '',
      left.effects ? 'Its masks and effects were left out.' : '',
      left.dashes ? 'Its dashed lines print without gaps.' : '',
      left.markers ? 'The arrows at the ends of its lines were left out.' : '',
    ].filter(Boolean);
  }

  /** Replaces each `use` with a copy of what it shows, that can be measured where it is. */
  private expandUses(): void {
    for (let use = this.svg.querySelector('use'); use; use = this.svg.querySelector('use')) {
      if (this.svg.getElementsByTagName('*').length > MOST_ELEMENTS) throw new Error(TOO_MUCH);
      const link = use.getAttribute('href') ?? use.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '';
      const target = link.startsWith('#') ? this.svg.ownerDocument.getElementById(link.slice(1)) : null;
      if (!target || target.contains(use)) {
        use.remove();
        continue;
      }
      const create = (name: string) => this.svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', name);
      const place = create('g');
      for (const { name, value } of use.attributes) if (!/^(x|y|width|height|(xlink:)?href)$/.test(name)) place.setAttribute(name, value);
      place.setAttribute('transform', `${use.getAttribute('transform') ?? ''} translate(${parseFloat(use.getAttribute('x')!) || 0} ${parseFloat(use.getAttribute('y')!) || 0})`);
      let copy = target.cloneNode(true) as Element;
      if (target.localName === 'symbol') {
        const symbol = copy;
        copy = create('svg');
        for (const { name, value } of symbol.attributes) copy.setAttribute(name, value);
        for (const side of ['width', 'height']) copy.setAttribute(side, use.getAttribute(side) ?? '100%');
        copy.append(...symbol.childNodes);
      }
      copy.removeAttribute('id');
      place.append(copy);
      use.replaceWith(place);
    }
  }

  private readShape(element: SVGGraphicsElement): SvgShape[] {
    if (element.closest(HIDDEN) || !this.isSeen(element)) return [];
    const matrix = element.getScreenCTM();
    if (!matrix) return [];
    const style = this.view.getComputedStyle(element);
    const { opacity, clips } = this.around(element, matrix);
    const fill = element.localName === 'line' ? null : this.isInk(style.fill, opacity * parseFloat(style.fillOpacity));
    const width = parseFloat(style.strokeWidth) * Math.sqrt(Math.abs(matrix.a * matrix.d - matrix.b * matrix.c));
    const ink = width > 0 ? this.isInk(style.stroke, opacity * parseFloat(style.strokeOpacity)) : null;
    if (fill === null && ink === null) return [];
    const paths = this.pathsOf(element, matrix);
    if (!paths.length) return [];
    if (ink !== null && style.strokeDasharray !== 'none') this.left.dashes = true;
    if ([style.markerStart, style.markerMid, style.markerEnd].some((marker) => marker && marker !== 'none')) this.left.markers = true;
    const line = ink === null ? null : { ink, width, cap: style.strokeLinecap, join: style.strokeLinejoin, limit: parseFloat(style.strokeMiterlimit) || 4 };
    return [{ paths, evenodd: style.fillRule === 'evenodd', fill, line, clips }];
  }

  private isSeen(element: Element): boolean {
    if (this.view.getComputedStyle(element).visibility !== 'visible') return false;
    for (let e: Element | null = element; e && e !== this.svg; e = e.parentElement) {
      if (this.view.getComputedStyle(e).display === 'none') return false;
    }
    return true;
  }

  /** What the element gets from itself and from what holds it. */
  private around(element: SVGGraphicsElement, matrix: DOMMatrix): { opacity: number; clips: Filled[][] } {
    let opacity = 1;
    const clips: Filled[][] = [];
    for (let e: Element | null = element; e && e !== this.svg.parentElement; e = e.parentElement) {
      const style = this.view.getComputedStyle(e);
      opacity *= parseFloat(style.opacity);
      if (e.hasAttribute('mask') || (style.filter && style.filter !== 'none')) this.left.effects = true;
      const id = /#([^")]+)/.exec(style.clipPath ?? '')?.[1];
      const clip = id && this.svg.ownerDocument.getElementById(id);
      if (!clip || clip.localName !== 'clipPath') continue;
      if (clip.getAttribute('clipPathUnits') === 'objectBoundingBox') this.left.effects = true;
      else clips.push(this.readClip(clip, e === element ? matrix : (e as SVGGraphicsElement).getScreenCTM() ?? matrix));
    }
    return { opacity, clips };
  }

  private readClip(clip: Element, matrix: DOMMatrix): Filled[] {
    return [...clip.querySelectorAll<SVGGraphicsElement>(SHAPES)].map((element) => {
      // The browser does not say where something not drawn is.
      const steps: DOMMatrix[] = [];
      for (let e: Element | null = element; e && e !== clip.parentElement; e = e.parentElement) {
        const own = (e as SVGGraphicsElement).transform?.baseVal.consolidate()?.matrix;
        if (own) steps.unshift(DOMMatrix.fromMatrix(own));
      }
      const place = steps.reduce((all, step) => all.multiply(step), DOMMatrix.fromMatrix(matrix));
      const evenodd = this.view.getComputedStyle(element).clipRule === 'evenodd';
      return { rings: this.pathsOf(element, place).map(({ points }) => points), evenodd };
    });
  }

  /** Is that color printed? White is not, and null is no color at all. */
  private isInk(paint: string, opacity: number): boolean | null {
    if (!paint || paint === 'none' || opacity < 0.5) return null;
    if (paint.startsWith('url')) {
      this.left.gradients = true;
      return true;
    }
    const [red, green, blue, alpha = 1] = paint.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
    if (!paint.startsWith('rgb')) return true;
    if (alpha * opacity < 0.5) return null;
    const isInk = Math.min(red, green, blue) < LIGHTEST_INK;
    if (isInk) this.inks.add([red, green, blue].join());
    return isInk;
  }

  private pathsOf(element: SVGGraphicsElement, matrix: Matrix): SubPath[] {
    const paths = readPath(outlineOf(element), matrix, this.tolerance);
    this.points += paths.reduce((sum, { points }) => sum + points.length, 0);
    if (this.points > MOST_POINTS) throw new Error(TOO_MUCH);
    return paths.filter(({ points }) => points.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)));
  }
}

/** Any basic shape written as a path. */
function outlineOf(element: SVGGraphicsElement): string {
  const value = (name: string) => (element as any)[name].baseVal.value as number;
  switch (element.localName) {
    case 'path':
      return element.getAttribute('d') ?? '';
    case 'rect': {
      const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(value);
      if (!(width > 0 && height > 0)) return '';
      const [hasX, hasY] = [element.hasAttribute('rx'), element.hasAttribute('ry')];
      const rx = Math.min(width / 2, hasX ? value('rx') : hasY ? value('ry') : 0);
      const ry = Math.min(height / 2, hasY ? value('ry') : hasX ? value('rx') : 0);
      if (!(rx > 0 && ry > 0)) return `M${x} ${y}h${width}v${height}h${-width}z`;
      const corner = (dx: number, dy: number) => `a${rx} ${ry} 0 0 1 ${dx} ${dy}`;
      const [w, h] = [width - 2 * rx, height - 2 * ry];
      return `M${x + rx} ${y}h${w}${corner(rx, ry)}v${h}${corner(-rx, ry)}h${-w}${corner(-rx, -ry)}v${-h}${corner(rx, -ry)}z`;
    }
    case 'circle':
    case 'ellipse': {
      const [rx, ry] = element.localName === 'circle' ? [value('r'), value('r')] : [value('rx'), value('ry')];
      if (!(rx > 0 && ry > 0)) return '';
      return `M${value('cx') - rx} ${value('cy')}a${rx} ${ry} 0 1 1 ${2 * rx} 0a${rx} ${ry} 0 1 1 ${-2 * rx} 0z`;
    }
    case 'line':
      return `M${value('x1')} ${value('y1')}L${value('x2')} ${value('y2')}`;
    default: {
      const points = element.getAttribute('points')?.trim();
      return points ? `M${points}${element.localName === 'polygon' ? 'z' : ''}` : '';
    }
  }
}
