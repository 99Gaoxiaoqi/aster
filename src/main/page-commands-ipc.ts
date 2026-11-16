// The channel side of page commands, kept apart from `index.ts` so it can be tested without Electron.
//
// `index.ts` still has to call `registerPageCommands` once and hand it a way to find the page on
// screen; nothing else about print / view-source / devtools lives there.

import { type CommandableContents, type PageCommand, runPageCommand } from './page-commands.js';

/** The one channel the renderer uses for all three commands. */
export const PAGE_COMMAND_CHANNEL = 'aster:page:command';

export const PAGE_COMMANDS: readonly PageCommand[] = ['print', 'viewSource', 'devTools'];

const isPageCommand = (value: unknown): value is PageCommand =>
  typeof value === 'string' && (PAGE_COMMANDS as readonly string[]).includes(value);

export interface PageCommandReply {
  readonly ok: boolean;
  readonly detail: string;
}

/** What the main process needs: somewhere to register, and a way to find the page on screen. */
export interface PageCommandHost {
  handle(channel: string, listener: (event: unknown, command: unknown) => PageCommandReply): void;
  getActive(): CommandableContents | null;
}

export const registerPageCommands = (host: PageCommandHost): void => {
  host.handle(PAGE_COMMAND_CHANNEL, (_event, command) => {
    // An unrecognised command is a caller bug, and saying so beats silently doing nothing: a typo in
    // the renderer would otherwise look exactly like a key that is not wired yet.
    if (!isPageCommand(command)) {
      return { ok: false, detail: `unknown page command: ${String(command)}` };
    }

    const contents = host.getActive();
    if (contents === null) {
      return { ok: false, detail: 'there is no page in front to act on' };
    }

    const result = runPageCommand(command, contents);
    return { ok: result.ran, detail: result.detail };
  });
};
