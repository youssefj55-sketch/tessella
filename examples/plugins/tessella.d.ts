// Types of the `tessella` object that Tessella gives every plugin (API 1).
// Copy this file next to your plugin's main.js to get completion and checks
// in your editor (add `// @ts-check` at the top of main.js).
//
// A plugin runs in its own Web Worker. It has no network, no storage and no
// access to the page: everything goes through this object, and each method
// that needs a permission fails unless manifest.json asks for it and the user
// accepted it.

declare namespace Tessella {
  /** A file of the vault. Hidden files (such as .git) are never listed. */
  interface FileEntry {
    path: string;
    kind: "note" | "canvas" | "base" | "image" | "audio" | "video" | "pdf" | "file";
    size: number;
    /** Last change, in milliseconds since 1970. */
    mtime: number;
  }

  interface SearchResult {
    total: number;
    paths: string[];
  }

  interface FetchInit {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
    headers?: Record<string, string>;
    body?: string;
  }

  interface FetchResponse {
    status: number;
    headers: Record<string, string>;
    body: string;
  }

  interface Command {
    /** a-z, 0-9 and -; unique within the plugin. */
    id: string;
    /** Shown in the command palette after the plugin's name. */
    name: string;
    run(): void | Promise<void>;
  }

  type EventName = "note-open" | "note-save" | "vault-change";
  interface EventData {
    "note-open": { path: string };
    "note-save": { path: string };
    "vault-change": { paths: string[] };
  }

  interface Api {
    readonly apiVersion: 1;
    readonly plugin: { readonly id: string; readonly name: string; readonly version: string; readonly permissions: readonly string[] };
    /** Shows a short message (at most 3 every 10 seconds). */
    notice(message: string): void;
    readonly commands: {
      add(command: Command): void;
    };
    readonly statusBar: {
      /** Text shown in the status bar (at most 80 characters); "" hides it. */
      set(text: string): void;
    };
    readonly codeBlocks: {
      /**
       * Draws fenced code blocks of `lang`. `render` returns Markdown, which
       * Tessella renders and sanitizes; it has 5 seconds.
       */
      register(lang: string, render: (source: string, context: { path: string }) => string | Promise<string>): void;
    };
    /** Needs "vault:read" (list, read, search) or "vault:write" (write, delete). */
    readonly vault: {
      list(): Promise<FileEntry[]>;
      /** Text of a note, with unsaved changes if it is open. */
      read(path: string): Promise<string>;
      search(query: string, limit?: number): Promise<SearchResult>;
      /** Creates or replaces a text file (.md, .canvas, .base, .tql, .txt, .csv, .json). */
      write(path: string, content: string): Promise<void>;
      /** Moves a file to the trash. */
      delete(path: string): Promise<void>;
    };
    /** Needs "editor". Each method answers null when no note is open. */
    readonly editor: {
      activePath(): Promise<string | null>;
      getText(): Promise<string | null>;
      getSelection(): Promise<string | null>;
      replaceSelection(text: string): Promise<void>;
    };
    /** Needs "vault:read". Resolves to a function that stops listening. */
    readonly events: {
      on<E extends EventName>(name: E, listener: (data: EventData[E]) => void | Promise<void>): Promise<() => void>;
    };
    /** The plugin's own data for this vault, as JSON (at most 1 MiB). */
    readonly data: {
      get(): Promise<unknown>;
      set(value: unknown): Promise<void>;
    };
    /** Needs "network:host" or "network:*.domain". https only. */
    readonly net: {
      fetch(url: string, init?: FetchInit): Promise<FetchResponse>;
    };
    /** Called when the plugin is turned off or the vault is closed. */
    onUnload(callback: () => void | Promise<void>): void;
  }
}

declare const tessella: Tessella.Api;
