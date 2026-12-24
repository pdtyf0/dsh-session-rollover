// 自检：中断恢复与事务日志生命周期（无第三方依赖，内存夹具替代宿主）
// 覆盖：建卷后崩溃→补注入并提交、已注入→只补改名、未建卷→直接重试、新卷消失→重试、
//       用户已在被中断的新卷发言→不重复注入、用户已改名→不覆盖、已提交→只清日志。
import assert from 'node:assert/strict';
import {performRollover} from '../src/application/rollover.mjs';
import {recoverTransition} from '../src/application/recovery.mjs';
import {createClusterIndex} from '../src/domain/cluster-index.mjs';

const HANDOFF = '【分卷交接】';

function makeState() {
    const files = {transition: null, handoffs: new Map(), pending: new Map(), readonly: new Map(), retry: new Map()};
    return {
        files,
        preflight() { files.healthy = true; },
        transitionGet: () => files.transition,
        transitionSave(rec) { files.transition = JSON.parse(JSON.stringify(rec)); return rec; },
        transitionClear() { files.transition = null; },
        handoffGet: (id) => files.handoffs.get(id) ?? null,
        handoffSave(id, payload) { files.handoffs.set(id, payload); },
        pendingAdd(rec) { files.pending.set(rec.sessionId, rec); return rec; },
        pendingRemove(id) { files.pending.delete(id); },
        pendingList: () => [...files.pending.values()],
        markReadonly(id, payload) {
            const rec = {readonly: true, ...payload};
            files.readonly.set(id, rec);
            return rec;
        },
        readonlyRecord: (id) => files.readonly.get(id) ?? null,
        isReadonly: (id) => files.readonly.get(id)?.readonly === true,
        retryGet: (id) => files.retry.get(id) ?? {attempts: 0},
        retrySave(id, attempts) { files.retry.set(id, {attempts}); },
    };
}

function makeHost({sessions, titles, events, failOn = {}, createdId = 'n-new'}) {
    const calls = {inject: [], rename: [], create: 0};
    const live = new Set(sessions);
    const host = {
        calls,
        listEvents: async (id) => (events[id] ?? []).slice(),
        sessionExists: async (id) => live.has(id),
        getTitle: async (id) => titles[id] ?? '',
        listTitles: async () => [...live].map((id) => ({sessionId: id, title: titles[id] ?? ''})),
        getTodos: async () => [],
        inFlightTools: async () => [],
        isSubagent: async () => false,
        listRunningJobs: async () => [],
        isUserRenamed: async () => false,
        createSession: async () => {
            calls.create += 1;
            if (failOn.create) throw new Error(failOn.create);
            live.add(createdId);
            events[createdId] = events[createdId] ?? [];
            titles[createdId] = titles[createdId] ?? '';
            return {sessionId: createdId};
        },
        injectFirstMessage: async (id, text) => {
            calls.inject.push({id, text});
            if (failOn.inject) throw new Error(failOn.inject);
            events[id] = [...(events[id] ?? []), {type: 'user/message', data: {content: [{text}], rollover: true}}];
        },
        renameSession: async (id, title) => {
            calls.rename.push({id, title});
            if (failOn.rename === id) throw new Error('rename failed');
            if (!live.has(id)) throw new Error(`session "${id}" is not live in this store`);
            titles[id] = title;
        },
        log: () => {},
    };
    return host;
}

const journalFor = (over = {}) => ({
    v: 1, startedAt: '2026-12-24T00:00:00.000Z', sourceSessionId: 's1', oldTitle: '会话A',
    oldTarget: '会话A-1', oldK: 0, newTarget: '会话A-2', newK: 2, oldVolume: 1,
    independent: false, clusterId: 'cluster:会话A', turnCount: 10, manual: false,
    step: 'T4', newSessionId: 'n1', injected: false, oldRenamed: false, ...over,
});

const handoffPayload = (over = {}) => ({
    rollover: 'v1', from_session_id: 's1', from_title: '会话A',
    cluster: {cluster_id: 'cluster:会话A', parent_session_id: 's1', vol_no: 2, independent: false},
    summary: {'任务目标': '继续实现中断重试'}, todos: [], current_step: '尚未开始',
    open_jobs: [], constraints: [], changed_files: [], created_at: '2026-12-24T00:00:00.000Z', ...over,
});

async function recover({journal, state, host, index = createClusterIndex(), persistence = {persist() { return true; }}}) {
    if (!state.files.transition) state.files.transition = journal;
    return recoverTransition({journal: state.files.transition ?? journal, host, index, state, persistence});
}

// 1. 建卷后、注入前中断：补注入 → 两头改名 → 提交 → 日志清空
{
    const state = makeState();
    const index = createClusterIndex();
    const host = makeHost({sessions: ['s1', 'n1'], titles: {s1: '会话A', n1: ''}, events: {}});
    state.files.handoffs.set('n1', handoffPayload());
    const out = await recover({journal: journalFor(), state, host, index});
    assert.equal(out.status, 'resumed');
    assert.equal(host.calls.inject.length, 1, '应当补一次交接注入');
    assert.ok(host.calls.inject[0].text.startsWith(HANDOFF));
    assert.deepEqual(host.calls.rename, [{id: 's1', title: '会话A-1'}, {id: 'n1', title: '会话A-2'}]);
    assert.equal(index.get('s1').rollover_state, 'sealed');
    assert.equal(index.get('s1').readonly_by_rollover, true);
    assert.equal(index.get('n1').vol_no, 2);
    assert.equal(index.get('n1').parent_session_id, 's1');
    assert.equal(state.files.transition, null, '事务日志必须清空');
    assert.equal(state.files.readonly.get('s1')?.readonly, true);
    assert.equal(state.files.pending.size, 0);
    console.log('ok 1 建卷后中断 → 补注入并提交');
}

// 2. 已注入、改名/提交前中断：不再重复注入
{
    const state = makeState();
    const index = createClusterIndex();
    const host = makeHost({sessions: ['s1', 'n1'], titles: {s1: '会话A', n1: '自动标题'},
        events: {n1: [{type: 'user/message', data: {content: [{text: `${HANDOFF} 进入第 2 卷`}]}}]}});
    const out = await recover({journal: journalFor({step: 'T5', injected: true}), state, host, index});
    assert.equal(out.status, 'resumed');
    assert.equal(host.calls.inject.length, 0, '已有交接消息时不得二次注入');
    assert.equal(host.calls.rename.length, 2);
    assert.equal(index.get('s1').rollover_state, 'sealed');
    assert.equal(state.files.transition, null);
    console.log('ok 2 已注入中断 → 只补改名与提交');
}

// 3. 还没建卷就中断：没有任何宿主副作用，直接标记重试
{
    const state = makeState();
    const host = makeHost({sessions: ['s1'], titles: {s1: '会话A'}, events: {}});
    const out = await recover({journal: journalFor({step: 'T3', newSessionId: null}), state, host});
    assert.equal(out.status, 'retry');
    assert.equal(out.reason, 'no-new-session');
    assert.equal(host.calls.create, 0);
    assert.equal(state.files.transition, null);
    console.log('ok 3 建卷前中断 → 直接重试');
}

// 4. 新卷已被删：不硬改空会话，登记重试
{
    const state = makeState();
    const host = makeHost({sessions: ['s1'], titles: {s1: '会话A'}, events: {}});
    const out = await recover({journal: journalFor(), state, host});
    assert.equal(out.status, 'retry');
    assert.equal(out.reason, 'new-session-missing');
    assert.equal(host.calls.rename.length, 0);
    assert.equal(state.files.transition, null);
    console.log('ok 4 新卷消失 → 不触碰直接重试');
}

// 5. 用户已在被中断的新卷发过言：不补注入，照常改名提交
{
    const state = makeState();
    const index = createClusterIndex();
    const host = makeHost({sessions: ['s1', 'n1'], titles: {s1: '会话A', n1: ''},
        events: {n1: [{type: 'user/message', data: {content: [{text: '我先说一句'}]}}]}});
    state.files.handoffs.set('n1', handoffPayload());
    const out = await recover({journal: journalFor(), state, host, index});
    assert.equal(out.status, 'resumed');
    assert.equal(host.calls.inject.length, 0, '已有用户消息时不得插入第二条开篇');
    assert.equal(index.get('n1').vol_no, 2);
    console.log('ok 5 新卷已有用户消息 → 不重复注入');
}

// 6. 旧卷期间被用户改名：保留用户名字，不覆盖
{
    const state = makeState();
    const index = createClusterIndex();
    const host = makeHost({sessions: ['s1', 'n1'], titles: {s1: '我自己起的名字', n1: ''},
        events: {n1: [{type: 'user/message', data: {content: [{text: `${HANDOFF} 进入第 2 卷`}]}}]}});
    const out = await recover({journal: journalFor(), state, host, index});
    assert.equal(out.status, 'resumed');
    assert.deepEqual(host.calls.rename, [{id: 'n1', title: '会话A-2'}], '旧卷改名必须让位给用户');
    assert.equal(host.titles?.s1 ?? '我自己起的名字', '我自己起的名字');
    assert.equal(index.get('s1').rollover_state, 'sealed');
    console.log('ok 6 用户改名优先 → 不覆盖');
}

// 7. 上次其实已提交：只清日志，不再动宿主
{
    const state = makeState();
    const index = createClusterIndex();
    index.record({sessionId: 's1', clusterId: 'cluster:会话A', parentSessionId: null, volNo: 1, nameSuffix: '-1', rolloverState: 'sealed', readonlyByRollover: true});
    const host = makeHost({sessions: ['s1', 'n1'], titles: {s1: '会话A-1', n1: '会话A-2'}, events: {}});
    const out = await recover({journal: journalFor({step: 'T7'}), state, host, index});
    assert.equal(out.status, 'committed');
    assert.equal(host.calls.rename.length, 0);
    assert.equal(state.files.transition, null);
    console.log('ok 7 已提交 → 只清日志');
}

// 8. 恢复过程中改名失败：弃未定名新卷并登记待清理，日志清空，交回重试
{
    const state = makeState();
    const host = makeHost({sessions: ['s1', 'n1'], titles: {s1: '会话A', n1: ''},
        events: {n1: [{type: 'user/message', data: {content: [{text: `${HANDOFF} 进入第 2 卷`}]}}]},
        failOn: {rename: 'n1'}});
    const out = await recover({journal: journalFor(), state, host});
    assert.equal(out.status, 'abandoned');
    assert.equal(out.reason, 'rename-new-failed');
    assert.equal(state.files.pending.get('n1')?.kind, 'abandoned-untitled');
    assert.equal(state.files.transition, null);
    console.log('ok 8 恢复改名失败 → 弃卷登记 + 重试');
}

// 9. 正常事务：日志在建卷前写入、提交后删除
{
    const state = makeState();
    const index = createClusterIndex();
    const events = {s1: Array.from({length: 10}, (_, i) => ({type: 'user/message', data: {content: [{text: `问题 ${i + 1}`}]}}))};
    const host = makeHost({sessions: ['s1'], titles: {s1: '会话A'}, events, createdId: 'n2'});
    const seen = [];
    const save = state.transitionSave;
    state.transitionSave = (rec) => { seen.push(rec.step); return save(rec); };
    const out = await performRollover({
        host, sessionId: 's1', index, persistence: {persist: () => true}, state,
        config: {threshold: 10}, summarySegments: [['任务目标', '实现中断自动重试']],
    });
    assert.equal(out.status, 'rolled-over');
    assert.deepEqual(seen, ['T3', 'T4', 'T5', 'T6', 'T7'], '事务日志步骤必须按序推进');
    assert.equal(state.files.transition, null, '提交后必须删除事务日志');
    assert.equal(index.get('s1').rollover_state, 'sealed');
    assert.equal(host.calls.inject.length, 1);
    console.log('ok 9 正常事务日志按序推进并清空');
}

// 10. 正常事务失败（注入失败）：登记待清理，同时删除日志（下次按新事务重试，不当作中断恢复）
{
    const state = makeState();
    const index = createClusterIndex();
    const events = {s1: Array.from({length: 10}, (_, i) => ({type: 'user/message', data: {content: [{text: `问题 ${i + 1}`}]}}))};
    const host = makeHost({sessions: ['s1'], titles: {s1: '会话A'}, events, createdId: 'n3', failOn: {inject: 'prompt failed'}});
    const out = await performRollover({
        host, sessionId: 's1', index, persistence: {persist: () => true}, state,
        config: {threshold: 10}, summarySegments: [['任务目标', '注入失败']],
    });
    assert.equal(out.status, 'failed');
    assert.equal(out.reason, 'inject-failed');
    assert.equal(state.files.pending.get('n3')?.kind, 'abandoned-untitled');
    assert.equal(state.files.transition, null, '已处理的失败不能留成中断日志');
    console.log('ok 10 正常事务失败 → 待清理 + 日志清空');
}

console.log('interruption recovery self-check PASS');

