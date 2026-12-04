export type Provider = 'gemini' | 'groq' | 'sambanova' | 'huggingface' | 'cohere' | 'cerebras' | 'openrouter' | 'mistral';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface CallOptions {
  system: string;
  messages: ChatMessage[];
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  /** seconds; when set the response is cached by prompt hash */
  cacheTtl?: number;
  /** absolute time (ms) after which no new model request may start (the platform kills a function at 300 s) */
  deadline?: number;
  timeoutMs?: number;
}

export interface AIResult {
  text: string;
  provider: Provider | 'cache';
  model?: string;
  cached?: boolean;
}

/** One planned Dart file with the public API other files may rely on. */
export interface PlannedFile {
  path: string;
  purpose: string;
  api: string;
}

export interface AppPlan {
  appName: string;
  packageName: string;
  description: string;
  language: string;
  rtl: boolean;
  colorSeed: string;
  details: string;
  features: string[];
  screens: string[];
  dependencies: string[];
  files: PlannedFile[];
}

export interface ProjectFile {
  path: string;
  content: string;
  /** content is base64 (binary file such as the app icon) */
  base64?: boolean;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** The time budget of this invocation is used up: save the progress and continue in a new invocation. */
export class SliceTimeoutError extends Error {}
