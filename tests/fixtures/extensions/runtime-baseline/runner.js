/**
 * The measurement half of `scripts/extensions-runtime-baseline.mjs`.
 *
 * It runs inside the fixture extension's options page, so every `chrome.*` call crosses the same
 * preload -> ipcMain -> ExtensionShims path a real extension uses. The page is opened only for this
 * purpose; the fixture itself stores no data and does no work in the background.
 *
 * The answers are normalised here, not in the Node runner: ids, tab ids and extension ids are the
 * parts that differ between two launches for reasons unrelated to the assembly layer. Keeping the
 * normalisation next to the calls makes it visible which field was considered volatile.
 */
;(() => {
  const SELF = chrome.runtime.id
  const text = (value) => String(value).split(SELF).join('__self__')

  const stableError = (error) => ({
    ok: false,
    error: text(error && error.message ? error.message : error)
  })

  const ok = (value) => ({ ok: true, value })

  const tabShape = (tab) => {
    const keep = [
      'active',
      'autoDiscardable',
      'discarded',
      'groupId',
      'highlighted',
      'incognito',
      'index',
      'pinned',
      'selected',
      'status',
      'title',
      'url'
    ]
    const row = {}
    for (const key of keep) {
      if (tab[key] !== undefined) row[key] = key === 'url' || key === 'title' ? text(tab[key]) : tab[key]
    }
    return row
  }

  const sortedTabs = async () => {
    const tabs = await chrome.tabs.query({})
    return [...tabs].sort((a, b) => String(a.url).localeCompare(String(b.url)))
  }

  const tabLabels = async () => {
    const tabs = await sortedTabs()
    return new Map(tabs.map((tab, index) => [tab.id, `tab:${index + 1}`]))
  }

  const runCase = async (cases, name, read) => {
    try {
      cases[name] = ok(await read())
    } catch (error) {
      cases[name] = stableError(error)
    }
  }

  const bookmarks = async () => {
    const cases = {}
    await runCase(cases, 'bookmarks.getTree', () => chrome.bookmarks.getTree())
    await runCase(cases, 'bookmarks.get.root', () => chrome.bookmarks.get('0'))
    await runCase(cases, 'bookmarks.getChildren.root', () => chrome.bookmarks.getChildren('0'))
    await runCase(cases, 'bookmarks.getSubTree.root', () => chrome.bookmarks.getSubTree('0'))
    await runCase(cases, 'bookmarks.getRecent.2', () => chrome.bookmarks.getRecent(2))
    await runCase(cases, 'bookmarks.search.text', () => chrome.bookmarks.search('A'))
    await runCase(cases, 'bookmarks.search.url', () =>
      chrome.bookmarks.search({ url: 'https://a.test/' })
    )
    await runCase(cases, 'bookmarks.get.missing', () => chrome.bookmarks.get('missing-id'))
    await runCase(cases, 'bookmarks.move.refused', () =>
      chrome.bookmarks.move('missing-id', { parentId: '2' })
    )
    return cases
  }

  const history = async () => {
    const cases = {}
    await runCase(cases, 'history.search.text', () =>
      chrome.history.search({ text: 'example', startTime: 0 })
    )
    await runCase(cases, 'history.search.range', () =>
      chrome.history.search({ startTime: 1_500, endTime: 2_500, text: '' })
    )
    await runCase(cases, 'history.getVisits.example', () =>
      chrome.history.getVisits({ url: 'https://example.com/' })
    )
    await runCase(cases, 'history.getVisits.unknown', () =>
      chrome.history.getVisits({ url: 'https://gone.test/' })
    )
    await runCase(cases, 'history.addUrl.refused', () =>
      chrome.history.addUrl({ url: 'aster://newtab/' })
    )
    return cases
  }

  const tabs = async () => {
    const cases = {}
    const labels = await tabLabels()
    const rows = (await sortedTabs()).map((tab, index) => ({
      id: labels.get(tab.id) ?? `tab:${index + 1}`,
      windowId: 'window:1',
      ...tabShape(tab)
    }))
    cases['tabs.query.all'] = ok(rows)
    cases['tabs.query.active'] = ok(rows.filter((row) => row.active === true))
    const first = (await sortedTabs())[0]
    cases['tabs.get.first'] = first === undefined
      ? ok(null)
      : await (async () => {
          try {
            return ok({
              id: labels.get(first.id) ?? 'tab:1',
              windowId: 'window:1',
              ...tabShape(await chrome.tabs.get(first.id))
            })
          } catch (error) {
            return stableError(error)
          }
        })()
    await runCase(cases, 'tabs.group.invalid', () => chrome.tabs.group({ tabIds: [999_999_999] }))
    const groupable = (await sortedTabs()).find((tab) => !String(tab.url).startsWith('chrome-extension://'))
    if (groupable === undefined) {
      cases['tabs.group.roundtrip'] = { ok: false, error: 'no non-extension tab to group' }
    } else {
      try {
        const groupId = await chrome.tabs.group({ tabIds: [groupable.id] })
        const group = await chrome.tabGroups.get(groupId)
        await chrome.tabs.ungroup([groupable.id])
        cases['tabs.group.roundtrip'] = ok({
          groupId: 'group:1',
          group: {
            id: 'group:1',
            collapsed: group.collapsed,
            color: group.color,
            title: group.title,
            windowId: 'window:1'
          }
        })
      } catch (error) {
        cases['tabs.group.roundtrip'] = stableError(error)
      }
    }
    return cases
  }

  const downloads = async (options) => {
    const cases = {}
    await runCase(cases, 'downloads.search.all', () => chrome.downloads.search({}))
    await runCase(cases, 'downloads.search.complete', () =>
      chrome.downloads.search({ state: 'complete' })
    )
    await runCase(cases, 'downloads.download.refused', () =>
      chrome.downloads.download({ url: 'notaurl' })
    )
    await runCase(cases, 'downloads.pause.invalid', () => chrome.downloads.pause(2_000_000_000))
    await runCase(cases, 'downloads.erase.invalid', () =>
      chrome.downloads.erase({ id: 2_000_000_000 })
    )
    if (typeof options?.downloadUrl !== 'string' || options.downloadUrl === '') {
      cases['downloads.download.complete'] = { ok: false, error: 'no download URL supplied' }
      return cases
    }
    try {
      const id = await chrome.downloads.download({
        url: options.downloadUrl,
        conflictAction: 'overwrite'
      })
      let row = null
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const found = await chrome.downloads.search({ id })
        row = found[0] ?? null
        if (row !== null && (row.state === 'complete' || row.state === 'interrupted')) break
        await new Promise((resolveWait) => setTimeout(resolveWait, 100))
      }
      if (row === null) {
        cases['downloads.download.complete'] = { ok: false, error: 'the download row did not appear' }
        return cases
      }
      globalThis.__asterRuntimeDownloadFile = row.filename
      cases['downloads.download.complete'] = ok({
        id: 'download:1',
        url: row.url,
        filename: '__downloaded_file__',
        state: row.state,
        paused: row.paused,
        canResume: row.canResume,
        error: row.error,
        bytesReceived: row.bytesReceived,
        totalBytes: row.totalBytes,
        fileSize: row.fileSize,
        startTime: '__start_time__',
        exists: row.exists,
        incognito: row.incognito,
        danger: row.danger
      })
      await chrome.downloads.erase({ id })
    } catch (error) {
      cases['downloads.download.complete'] = stableError(error)
    }
    return cases
  }

  const management = async () => {
    const cases = {}
    const clean = (row) => JSON.parse(text(JSON.stringify(row)))
    const all = (await chrome.management.getAll()).map(clean)
    all.sort((a, b) => String(a.id).localeCompare(String(b.id)))
    cases['management.getAll'] = ok(all)
    cases['management.getSelf'] = await (async () => {
      try {
        return ok(clean(await chrome.management.getSelf()))
      } catch (error) {
        return stableError(error)
      }
    })()
    cases['management.get.self'] = await (async () => {
      try {
        return ok(clean(await chrome.management.get(SELF)))
      } catch (error) {
        return stableError(error)
      }
    })()
    cases['management.get.missing'] = await (async () => {
      try {
        return ok(clean(await chrome.management.get('missing-extension')))
      } catch (error) {
        return stableError(error)
      }
    })()
    await runCase(cases, 'management.permissionWarnings', () =>
      chrome.management.getPermissionWarningsById(SELF)
    )
    return cases
  }

  const identity = async () => {
    const cases = {}
    await runCase(cases, 'identity.profile', () => chrome.identity.getProfileUserInfo())
    await runCase(cases, 'identity.token.refused', () => chrome.identity.getAuthToken({ interactive: false }))
    cases['identity.redirectUrl'] = ok(text(chrome.identity.getRedirectURL('callback')))
    return cases
  }

  const offscreen = async () => {
    const cases = {}
    await runCase(cases, 'offscreen.has.before', () => chrome.offscreen.hasDocument())
    await runCase(cases, 'offscreen.create', () =>
      chrome.offscreen.createDocument({
        url: chrome.runtime.getURL('offscreen.html'),
        reasons: [chrome.offscreen.Reason.TESTING],
        justification: 'Aster extension assembly baseline'
      })
    )
    await runCase(cases, 'offscreen.has.during', () => chrome.offscreen.hasDocument())
    await runCase(cases, 'runtime.getContexts.offscreen', async () => {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT']
      })
      return contexts.map((context) => {
        const row = {}
        for (const key of ['contextType', 'documentOrigin', 'documentUrl', 'frameId', 'incognito', 'tabId', 'windowId']) {
          if (context[key] !== undefined) row[key] = key === 'documentOrigin' || key === 'documentUrl' ? text(context[key]) : context[key]
        }
        return row
      })
    })
    await runCase(cases, 'offscreen.close', () => chrome.offscreen.closeDocument())
    await runCase(cases, 'offscreen.has.after', () => chrome.offscreen.hasDocument())
    return cases
  }

  const debuggerFamily = async () => {
    const cases = {}
    const cleanTargets = async () => {
      const labels = await tabLabels()
      const targets = await chrome.debugger.getTargets()
      return [...targets]
        .sort((a, b) => String(a.url).localeCompare(String(b.url)))
        .map((target, index) => ({
          id: `target:${index + 1}`,
          tabId: labels.get(target.tabId) ?? `target:${index + 1}`,
          type: target.type,
          title: target.title,
          url: text(target.url)
        }))
    }
    cases['debugger.getTargets'] = await (async () => {
      try {
        return ok(await cleanTargets())
      } catch (error) {
        return stableError(error)
      }
    })()
    cases['debugger.attach.invalid'] = await (async () => {
      try {
        return ok(await chrome.debugger.attach({ tabId: 999_999_999 }, '1.3'))
      } catch (error) {
        return stableError(error)
      }
    })()
    // attach/send/detach is deliberately not measured here: the CDP connection that runs this
    // function is itself a debugger on the target side, so a second attach answers "already
    // attached" and the reading would describe the instrument, not the product. The invalid-tab
    // case below still crosses the real debugger method, and getTargets proves the family is wired.
    return cases
  }

  globalThis.__asterRuntimeBaseline = async (options = {}) => {
    const families = {}
    families.bookmarks = await bookmarks()
    families.history = await history()
    families.tabs = await tabs()
    families.downloads = await downloads(options)
    families.management = await management()
    families.identity = await identity()
    families.offscreen = await offscreen()
    families.debugger = await debuggerFamily()
    return { extensionId: '__self__', families }
  }

  globalThis.__asterRuntimeBaselineReady = true
})()
