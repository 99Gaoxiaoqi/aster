/**
 * The tool table: what a model is told it can do.
 *
 * Moved out of `agent/index.ts` verbatim (2026-12-12, #106). The array is the model's whole view of
 * this agent, so it is data rather than code: nothing here reads module state, and
 * `tests/tool-table.test.ts` serialises it against `tests/fixtures/tool-table.json`, so a later move
 * that changes one description by one character fails a test instead of shipping.
 *
 * The prompt text stayed behind for now: `tests/agent-prompt.test.ts` reads both regions out of the
 * agent source as text, and moving one of them is its own commit with its own test change.
 */

export interface ToolFunction {
  name: string
  description: string
  parameters: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
    additionalProperties: false
  }
}

export const TOOL_FUNCTIONS: ToolFunction[] = [
  {
    name: 'fetch_page',
    description:
      'Read a public web page as text without opening a tab. Use this first for public pages; use open_tab only when you need to interact, sign in, or see the layout. It does not carry your browser cookies or logins, so pages behind a sign-in will look logged out.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute http(s) URL.' },
        maxChars: { type: 'number', description: 'Maximum text length. Defaults to 24000.' }
      },
      required: ['url'],
      additionalProperties: false
    }
  },
  {
    name: 'web_search',
    description:
      'Search the web and get a list of pages with titles, URLs and short summaries. Use it to find pages when you do not know the URL, then read the useful ones with fetch_page. The service is chosen in Settings; it is not the open tab and does not use the user’s logins.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to search for. Keep it short.' },
        count: { type: 'number', description: 'Number of results, 1 to 20. Defaults to 8.' }
      },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'list_tabs',
    description: "List the browser tabs you can use: the user's open tabs across Profiles (each tagged with its Profile) and your own agent tabs.",
    parameters: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'read_tab',
    description:
      'Read the visible text of a tab. Omit tabId for the active tab. Prefer this over screenshots for prose and data.',
    parameters: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab id from list_tabs.' },
        maxChars: { type: 'number', description: 'Maximum text length. Defaults to 24000.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'screenshot_tab',
    description: 'Capture what a tab currently looks like. Use for layout, charts, images, or visual state.',
    parameters: {
      type: 'object',
      properties: { tabId: { type: 'number', description: 'Tab id from list_tabs.' } },
      additionalProperties: false
    }
  },
  {
    name: 'open_tab',
    description:
      'Open a URL in a background tab owned by this run. Use sparingly and only for interaction, sign-in, or visual inspection.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute http(s) URL.' },
        group: { type: 'string', description: 'Short task label. Defaults to “Agent work”.' }
      },
      required: ['url'],
      additionalProperties: false
    }
  },
  {
    name: 'navigate_tab',
    description: 'Navigate one of your own agent tabs to a new URL.',
    parameters: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Your agent tab id.' },
        url: { type: 'string', description: 'Absolute http(s) URL.' }
      },
      required: ['tabId', 'url'],
      additionalProperties: false
    }
  },
  {
    name: 'close_tab',
    description: 'Close one of your own agent tabs when it is no longer needed.',
    parameters: {
      type: 'object',
      properties: { tabId: { type: 'number', description: 'Your agent tab id.' } },
      required: ['tabId'],
      additionalProperties: false
    }
  },
  {
    name: 'list_requests',
    description:
      'List what a tab asked the network for: one entry per main-document, XHR or fetch request with method, status, type, url and size. Collection is always on and keeps the last 500 requests; images, scripts and other static files are not kept. The result says when collection started - requests from before that are not in it, and a note says so when the page itself loaded first. If collection could not start on that tab it says available: false with the reason, which is not the same as an empty list. Use it when a page looks empty, a list never fills, or the interface is missing data the site clearly loaded. Omit tabId for the active tab.',
    parameters: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab id from list_tabs. Defaults to the active tab.' },
        filter: { type: 'string', description: 'Keep only urls containing this text, case-insensitive.' },
        limit: { type: 'number', description: 'How many entries to return, 1 to 200. Defaults to 50.' },
        afterSequence: {
          type: 'number',
          description: 'Return only requests newer than this sequence, from a previous result cursor.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'read_response',
    description:
      'Read one request from list_requests: its headers and body. Authorization, cookie and set-cookie values are never returned, only their names. Bodies are cut at 32 KB and the result says how much was cut and how long the whole body was. A body that Chromium no longer holds (after a navigation) reports that instead of an empty body.',
    parameters: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab id from list_tabs. Defaults to the active tab.' },
        requestId: { type: 'string', description: 'The requestId from list_requests.' },
        part: {
          type: 'string',
          enum: ['request', 'response'],
          description: 'Read what was sent, or what came back. Defaults to response.'
        },
        maxChars: { type: 'number', description: 'Maximum body characters, up to 32768. Defaults to 32768.' }
      },
      required: ['requestId'],
      additionalProperties: false
    }
  },
  {
    name: 'network_start',
    description:
      'Clear the collected network entries for a tab, and optionally keep only urls containing a pattern. Use it before triggering one interaction so list_requests shows that interaction alone. Collection stays on afterwards.',
    parameters: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab id from list_tabs. Defaults to the active tab.' },
        pattern: { type: 'string', description: 'Keep only urls containing this text, case-insensitive.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'observe',
    description:
      'List what you can act on in a tab, one line per control, each with a short reference like r7. Call it before act and again after anything that changes the page: a reference from an older observe refuses to run rather than guessing what it meant. A big page is narrowed on the page side with within, role and text, so ask for the part you want instead of paging through all of it - references are positions in the answer you asked for, so a narrowed observe renumbers them and an older one must not be mixed in. scanned says how many controls were visible before the filter and total how many survived it: 1 of 126 means the filter worked, 40 of 40 means it matched nothing and you should widen. Hidden and zero-size elements are left out and counted in warnings; iframes and shadow roots are counted but their contents are not listed. A tab in a private window is refused, never answered with an empty list.',
    parameters: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Your agent tab id. Defaults to the active tab.' },
        format: {
          type: 'string',
          enum: ['aria', 'dom'],
          description: 'aria lists role and name; dom adds type, id, class and form state. Defaults to aria.'
        },
        limit: { type: 'number', description: 'How many controls to return. Defaults to 80 for aria and 40 for dom; the answer is trimmed to fit one tool result and says so with how to ask for less.' },
        start: { type: 'number', description: 'Where to resume, using the next value from the previous answer.' },
        within: { type: 'string', description: 'A CSS selector: only controls inside this subtree are listed. Cheaper than paging when you know where the thing is.' },
        role: { type: 'string', description: 'Only controls whose role is this, e.g. button or link.' },
        text: { type: 'string', description: 'Only controls whose name contains this text (case-insensitive). Long product titles match several; check scanned to see what the filter left.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'act',
    description:
      'Do one thing to one observed control: click, fill, type, press, scroll or select. Then wait until the page goes quiet and say what happened, as effect: navigated / changed / none / unknown. none means the click reached the page and nothing reacted - do not click it again. settled:false with pendingRequests means the page is still loading. It works only in tabs this agent opened, never in the person\'s own tab. A click or Enter that would submit a form, start a download or open a file picker is refused unless you pass the approval token and its summary from confirm_action; when refused, nothing was dispatched.',
    parameters: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Your agent tab id.' },
        ref: { type: 'string', description: 'A reference from observe, like r7.' },
        action: {
          type: 'string',
          enum: ['click', 'fill', 'type', 'press', 'scroll', 'select'],
          description: 'Click it, set its value, append text, send a key, scroll it, or choose one of its options.'
        },
        value: { type: 'string', description: 'The text for fill or type, the option for select, or the key for press (default Enter).' },
        key: { type: 'string', description: 'Key name for press, default Enter.' },
        dy: { type: 'number', description: 'Pixels to scroll, for scroll.' },
        approval: {
          type: 'object',
          description:
            'The approval object returned by confirm_action, verbatim. Required when the control would submit a form, start a download or open a file picker.'
        },
        approvalSummary: {
          type: 'string',
          description: 'The exact summary sentence the person approved, copied from the confirm_action call.'
        }
      },
      required: ['tabId', 'ref', 'action'],
      additionalProperties: false
    }
  },
  {
    name: 'expect',
    description:
      'Wait until one observed control reaches a state: a text value, a checked flag, an enabled flag, or visible text inside it. Returns met:true when it holds, met:false with timedOut when it did not, and stale when the page changed underneath it. The wait is bounded: 5 seconds by default, 30 at most.',
    parameters: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Your agent tab id.' },
        ref: { type: 'string', description: 'A reference from observe, like r7.' },
        value: { type: 'string', description: 'Wait until the control value equals this.' },
        checked: { type: 'boolean', description: 'Wait until checked matches this.' },
        enabled: { type: 'boolean', description: 'Wait until enabled matches this.' },
        text: { type: 'string', description: 'Wait until this text appears inside the control.' },
        timeoutMs: { type: 'number', description: 'How long to wait, default 5000, at most 30000.' }
      },
      required: ['tabId', 'ref'],
      additionalProperties: false
    }
  },
  {
    name: 'list_skills',
    description: 'List Markdown skills saved locally in Aster.',
    parameters: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'read_skill',
    description: 'Read the full contents of one locally saved Markdown skill.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Skill name without the .md extension.' } },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'replay_skill',
    description:
      'Run a saved skill step by step: each recorded go / click / fill / select / check / enter / submit becomes the same browser call this tool would make itself, so approvals, ownership and the repeat window still apply. Stops at the first step that does not take and says which one; the remaining steps do not run.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Skill name without the .md extension.' }
      },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'confirm_action',
    description:
      'Ask the user before a consequential action: sending, posting, submitting, paying, deleting, or uploading. Provide the exact facts shown on the action. Return only after receiving a decision. If the result says changed, the page navigated while the card waited; read it again before asking again.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['send', 'post', 'submit', 'pay', 'delete', 'upload'],
          description: 'What kind of consequential action this is.'
        },
        summary: { type: 'string', description: 'One sentence saying exactly what will happen.' },
        tabId: { type: 'number', description: 'The tab where the action will happen.' },
        url: { type: 'string', description: 'The page address when no tabId is known.' },
        recipient: { type: 'string', description: 'Who receives a message, including name and address.' },
        message: { type: 'string', description: 'The message, post, or comment exactly as it will go.' },
        amount: { type: 'string', description: 'The amount with currency, for example €97.00.' },
        merchant: { type: 'string', description: 'Who is paid.' },
        item: { type: 'string', description: 'What is deleted, uploaded, or submitted.' },
        details: {
          type: 'array',
          items: { type: 'string' },
          description: 'Other facts the user needs, for example travel dates or the selected plan.'
        }
      },
      required: ['action', 'summary'],
      additionalProperties: false
    }
  },
  {
    name: 'list_media',
    description:
      'List the video, audio and streaming media the tab has loaded, with the qualities each offers. Omit tabId for the active tab. Use this before download_video.',
    parameters: {
      type: 'object',
      properties: { tabId: { type: 'number', description: 'Tab id from list_tabs.' } },
      additionalProperties: false
    }
  },
  {
    name: 'download_video',
    description:
      'Download media from a tab: an item from list_media by itemId, or the tab/page by url. A stream runs yt-dlp and shows the user a permission card first; a plain file downloads through the browser. The download appears in the Downloads list.',
    parameters: {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Tab id from list_tabs. Defaults to the active tab.' },
        itemId: { type: 'string', description: 'An item id from list_media.' },
        url: { type: 'string', description: 'A page to let yt-dlp analyze, when no item is chosen.' },
        quality: {
          type: 'string',
          enum: ['best', '1080', '720', '480', 'audio'],
          description: 'Quality to download. Defaults to best.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'delegate',
    description:
      'Hand independent pieces of a task to helpers that work at the same time, each in its own background tabs with a fresh context. They do not see this conversation, so write each prompt so it stands alone: what to find, where, and what to return. Use it for several sources or products that each take a few steps, not for one quick lookup. Up to four tasks per call, three at a time. Returns every helper findings.',
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'A short name the user sees.' },
              prompt: { type: 'string', description: 'The whole task, standing alone.' }
            },
            additionalProperties: false
          }
        }
      },
      required: ['tasks'],
      additionalProperties: false
    }
  },
  {
    name: 'media',
    description:
      'Run yt-dlp, ffmpeg or ffprobe with explicit arguments: download media, convert, cut, merge, extract audio, or inspect a file. Runs in the Downloads folder with the tools on PATH and yt-dlp signed in with the user\'s cookies. It writes only in Downloads unless the user allows another folder; every run asks through a permission card that can be remembered. Options that start other programs or load code are refused.',
    parameters: {
      type: 'object',
      properties: {
        program: {
          type: 'string',
          enum: ['yt-dlp', 'ffmpeg', 'ffprobe'],
          description: 'The program to run.'
        },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: 'Arguments one per item, unquoted (no shell, pipes, globs or ~ expansion).'
        }
      },
      required: ['program', 'args'],
      additionalProperties: false
    }
  }
]
