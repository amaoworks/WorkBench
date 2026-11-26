const ENDPOINT = '/api/modules/investment/watchlists';
const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));

export async function loadWatchlists(request = fetch) {
    // Fetch while the chart starts, including the CSRF token needed for an
    // immediate save when the user edits or leaves the page.
    const [response, csrf] = await Promise.all([
        request(ENDPOINT, { credentials: 'same-origin', signal: AbortSignal.timeout(10000) }),
        request('/api/auth/csrf', { credentials: 'same-origin', signal: AbortSignal.timeout(10000) }),
    ]);
    if (!response.ok || !csrf.ok) throw new Error('无法读取已保存的自选表，请重新加载。');
    const initial = await response.json();
    let token = (await csrf.json()).token;
    if (!Number.isSafeInteger(initial.revision) || initial.revision < 0 || !token || !('state' in initial)) throw new Error('自选表响应无效，请重新加载。');
    const transmit = async draft => {
        const body = JSON.stringify(draft);
        if (new TextEncoder().encode(body).length > 24 * 1024) throw new Error('自选表内容超过保存限制，请减少列表或标的。');
        const send = () => request(ENDPOINT, {
            method: 'PUT', credentials: 'same-origin', keepalive: true, signal: AbortSignal.timeout(15000),
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token }, body,
        });
        let response = await send();
        if (response.status === 400 && (await response.clone().json().catch(() => null))?.code === 'csrf_failed') {
            const refreshed = await request('/api/auth/csrf', { credentials: 'same-origin', signal: AbortSignal.timeout(10000) });
            if (!refreshed.ok) throw new Error('无法确认自选表已保存，请重试。');
            token = (await refreshed.json()).token;
            response = await send();
        }
        const result = await response.json().catch(() => null);
        if (!response.ok) {
            const error = new Error(result?.message || '无法确认自选表已保存，请重试。');
            error.conflict = response.status === 409;
            throw error;
        }
        if (!Number.isSafeInteger(result?.revision) || !Number.isSafeInteger(result?.sequence) || result.sequence < draft.sequence) throw new Error('无法确认自选表已保存，请重试。');
        return result.revision;
    };
    const writer = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const baseRevision = initial.revision;
    let sequence = 0, staged;
    const stage = state => {
        if (!staged || JSON.stringify(staged.state) !== JSON.stringify(state)) {
            staged = { revision: baseRevision, writer, sequence: ++sequence, state };
        }
        return staged;
    };
    return {
        initial, stage,
        save: (_revision, state) => transmit(stage(state)),
    };
}

function snapshot(api) {
    return {
        lists: Object.values(api.getAllLists() || {}).map(({ id, title, symbols }) => ({ id, title, symbols: [...symbols] })),
        activeId: api.getActiveListId() || '',
    };
}

export async function bindWatchlists(widget, { initial, save, stage = () => {} }, report = () => {}) {
    const api = await widget.watchList();
    if (!api) throw new Error('无法恢复自选表，请重新加载。');
    if (initial.state !== null) {
        const { lists, activeId } = initial.state;
        const previous = Object.keys(api.getAllLists() || {});
        // Keep stable IDs across browsers. Add saved lists before deleting local
        // defaults so the library does not create an extra fallback list.
        for (const list of lists) {
            api.createList(list.title, [...list.symbols], list.id);
        }
        await nextTask();
        for (const list of lists) {
            api.renameList(list.id, list.title);
        }
        if (activeId) api.setActiveList(activeId);
        for (const id of previous) if (!lists.some(list => list.id === id)) api.deleteList(id);
        await nextTask();
    }

    const drafts = watchlistDrafts({ initial: {
        revision: initial.revision,
        state: initial.state === null ? null : snapshot(api),
    }, save, stage }, report);
    let disposed = false, timer;
    const capture = () => drafts.set(snapshot(api));
    const changed = () => {
        if (disposed) return;
        clearTimeout(timer);
        // The library emits list events before its async state update.
        timer = setTimeout(() => { timer = undefined; capture(); void drafts.flush(); }, 0);
    };
    const captureDeferred = () => {
        if (timer === undefined) return;
        clearTimeout(timer);
        timer = undefined;
        return nextTask().then(() => { if (!disposed) capture(); });
    };
    const subscriptions = ['onListAdded', 'onListChanged', 'onListRemoved', 'onListRenamed', 'onActiveListChanged'].map(name => api[name]());
    for (const event of subscriptions) event.subscribe(null, changed);
    if (initial.state === null) changed();
    return {
        async flush() {
            const deferred = captureDeferred();
            if (deferred) await deferred;
            await drafts.flush();
        },
        async retry() {
            const deferred = captureDeferred();
            if (deferred) await deferred;
            await drafts.retry();
        },
        dispose({ discard = false } = {}) {
            if (disposed) return;
            clearTimeout(timer);
            if (!discard) capture();
            disposed = true;
            for (const event of subscriptions) event.unsubscribe(null, changed);
            drafts.dispose({ discard });
        },
    };
}

export function watchlistDrafts({ initial, save, stage = () => {} }, report = () => {}) {
    let revision = initial.revision;
    let acknowledged = initial.state === null ? '' : JSON.stringify(initial.state);
    let pending = null, running = null, failed = false, conflict = false, disposed = false;
    const show = error => { if (!disposed) report(error); };
    const sendPending = () => {
        if (running) return running;
        if (failed || !pending) return Promise.resolve();
        running = (async () => {
            while (pending && !failed && !disposed) {
                const state = pending;
                pending = null;
                try {
                    revision = await save(revision, state);
                    acknowledged = JSON.stringify(state);
                    if (pending && JSON.stringify(pending) === acknowledged) pending = null;
                    show(null);
                } catch (error) {
                    pending ??= state;
                    failed = true;
                    conflict = error.conflict === true;
                    show(error);
                }
            }
        })().finally(() => { running = null; });
        return running;
    };
    return {
        set(state) {
            if (disposed) return;
            // A change back to the acknowledged state still needs a write when
            // another edit has already been sent.
            pending = running || failed || JSON.stringify(state) !== acknowledged ? state : null;
            if (pending) stage(pending);
        },
        flush: sendPending,
        retry() {
            if (conflict) return;
            failed = false;
            return sendPending();
        },
        dispose({ discard = false } = {}) {
            if (disposed) return;
            disposed = true;
            // The backend's writer/sequence check lets the latest snapshot
            // overtake an in-flight save when the document is leaving.
            if (!discard && pending && !conflict) void save(revision, pending).catch(() => {});
            pending = null;
        },
    };
}
