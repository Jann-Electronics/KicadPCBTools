import { Injectable, isDevMode } from '@angular/core';

export type ErrorKind = 'busy' | 'connection' | 'no-board' | 'api' | 'error';

export class BridgeError extends Error {
  constructor(
    readonly kind: ErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export interface Progress {
  step: string;
  canCancel: boolean;
}

type Answer<T> = { value: T } | { error: { kind: ErrorKind; message: string } };

interface Api {
  call(tool: string, command: string, args: object, job: string): Promise<Answer<unknown>>;
  progress(job: string): Promise<Progress | null>;
  cancel(job: string): Promise<void>;
}

/** Calls the Python methods marked with @command or @poll. */
@Injectable({ providedIn: 'root' })
export class Bridge {
  private readonly api = connect();

  async call<T>(tool: string, command: string, args: object = {}, job = ''): Promise<T> {
    const answer = (await (await this.api).call(tool, command, args, job)) as Answer<T>;
    if ('error' in answer) throw new BridgeError(answer.error.kind, answer.error.message);
    return answer.value;
  }

  async progress(job: string): Promise<Progress | null> {
    return (await this.api).progress(job);
  }

  async cancel(job: string): Promise<void> {
    await (await this.api).cancel(job);
  }
}

function connect(): Promise<Api> {
  const ready = () => (window as unknown as { pywebview?: { api?: Api } }).pywebview?.api;
  if (isDevMode() && !('chrome' in window && 'webview' in (window as any).chrome)) return Promise.resolve(httpApi());
  const api = ready();
  if (api && 'call' in api) return Promise.resolve(api);
  return new Promise((resolve) =>
    window.addEventListener('pywebviewready', () => resolve(ready()!), { once: true }),
  );
}

/** With 'ng serve' in a browser, the bridge is tests/dev_bridge.py. */
function httpApi(): Api {
  const post = async (method: string, ...args: unknown[]) => {
    const response = await fetch(`/bridge/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!response.ok) throw new BridgeError('connection', 'Start the development bridge: python -m tests.dev_bridge');
    return (await response.json()).result;
  };
  return {
    call: (...args) => post('call', ...args),
    progress: (job) => post('progress', job),
    cancel: (job) => post('cancel', job),
  };
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
