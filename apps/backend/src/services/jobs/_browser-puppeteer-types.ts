/**
 * Minimal Puppeteer type surface shared between
 * `puppeteer-driver.ts` and the helper modules it composes. We model
 * only the calls the driver / helpers make — the real `puppeteer`
 * import is lazy (it lives in optionalDependencies), so we keep
 * Node-side type-checking decoupled from the upstream package.
 */

export interface PuppeteerLike {
  launch(opts: unknown): Promise<PuppeteerBrowser>;
}

export interface PuppeteerBrowser {
  newPage(): Promise<PuppeteerPage>;
  close(): Promise<void>;
}

export interface PuppeteerPage {
  goto(url: string, opts?: { timeout?: number; waitUntil?: string }): Promise<{ status(): number } | null>;
  url(): string;
  $(selector: string): Promise<PuppeteerHandle | null>;
  $$(selector: string): Promise<PuppeteerHandle[]>;
  // The signature is intentionally loose — `evaluate` runs the callback
  // in the browser context where DOM types live; the Node typechecker
  // should not try to type the body.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  evaluate(fn: any, ...args: any[]): Promise<any>;
  type(selector: string, value: string, opts?: { delay?: number }): Promise<void>;
  click(selector: string, opts?: { delay?: number }): Promise<void>;
  setDefaultTimeout(ms: number): void;
  waitForSelector(selector: string, opts?: { timeout?: number; visible?: boolean }): Promise<PuppeteerHandle | null>;
  content(): Promise<string>;
  close(): Promise<void>;
}

export interface PuppeteerHandle {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  evaluate(fn: any): Promise<any>;
  uploadFile?(...paths: string[]): Promise<void>;
}
