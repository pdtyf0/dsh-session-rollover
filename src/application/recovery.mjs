// dsh-session-rollover · 中断恢复：把上次被中断的分卷事务接着做完，或安全中止后重试一次
// 判定全部基于宿主当前状态（新卷是否还在、有没有交接消息、标题现名），不依赖「上次做到第几步」的序号，
// 因此同一份日志重复恢复是幂等的；恢复与正常事务共用 T8 提交（commitCluster），索引写法一致。
import {textOf} from '../domain/summary.mjs';
import {countTurns} from '../domain/turns.mjs';
import {renderHandoffMessage} from './handoff-message.mjs';
import {commitCluster} from './rollover.mjs';

const HANDOFF_PREFIX = '【分卷交接】';

/**
 * @param {object} deps
 * @param {object} deps.journal state.transitionGet() 读出的进行中事务日志
 * @param {object} deps.host 绑定来源会话的宿主适配器（与正常事务同一个）
 * @param {object} deps.index 簇索引
 * @param {object} deps.state 旁路状态存储
 * @param {object} deps.persistence 索引持久化
 * @param {(step: string, data?: object) => void} [deps.mark] 诊断回调
 * @returns {Promise<{status: 'skipped'|'committed'|'resumed'|'abandoned'|'retry', reason?: string,
 *   newSessionId?: string, degraded?: boolean, error?: string}>}
 */
export async function recoverTransition({
                                            journal, host, index, state, persistence,
                                            mark = () => {}, now = () => new Date().toISOString(),
                                        }) {
    const clear = () => { try { state?.transitionClear?.(); } catch { /* 删不掉留到下次启动再判 */ } };
    if (!journal || journal.v !== 1 || typeof journal.sourceSessionId !== 'string' || !journal.sourceSessionId) {
        return {status: 'skipped', reason: 'no-journal'};
    }
    const sourceId = journal.sourceSessionId;
    if (index.get(sourceId)?.rollover_state === 'sealed') { // 上次其实已经提交，只是日志没删掉
        clear();
        return {status: 'committed', reason: 'already-sealed'};
    }
    const newSessionId = journal.newSessionId;
    if (!newSessionId) { // 还停在建会话之前：没有任何宿主副作用，直接重试
        clear();
        return {status: 'retry', reason: 'no-new-session'};
    }
    let exists = true;
    try { exists = await host.sessionExists(newSessionId); } catch { exists = true; }
    if (!exists) { // 新卷被删/宿主不再持有：没有可恢复对象
        clear();
        mark('recovery:new-session-missing', {newSessionId});
        return {status: 'retry', reason: 'new-session-missing', newSessionId};
    }

    const abandon = (reason, error) => {
        try {
            state?.pendingAdd?.({
                sessionId: newSessionId, kind: 'abandoned-untitled', reason: `interrupted-${reason}`,
                at: now(), error: error == null ? undefined : String(error),
            });
        } catch { /* 登记失败不阻断重试 */ }
        mark('recovery:abandon', {newSessionId, reason});
    };

    let events = [];
    try { events = await host.listEvents(newSessionId) ?? []; } catch { events = []; }
    const hasHandoff = events.some(e => textOf(e).startsWith(HANDOFF_PREFIX));
    const hasUserMessage = events.some(e => (e.type ?? e.kind) === 'user/message');
    if (!hasHandoff) {
        if (hasUserMessage) {
            // 宿主已写入过用户消息（交接或用户本人）：不再补注入，避免新卷出现两条开篇。
            mark('recovery:injection-unverified', {newSessionId});
        } else {
            const payload = state?.handoffGet?.(newSessionId);
            if (!payload) { // 没有交接正文就无法补注入：弃卷后重来，旧卷不动
                abandon('handoff-missing');
                clear();
                return {status: 'abandoned', reason: 'handoff-missing', newSessionId};
            }
            try {
                await host.injectFirstMessage(newSessionId, renderHandoffMessage(payload, {
                    volume: payload.cluster?.vol_no ?? null, at: payload.created_at ?? null,
                }));
            } catch (e) {
                abandon('inject-failed', e?.message ?? e);
                clear();
                return {status: 'abandoned', reason: 'inject-failed', newSessionId, error: String(e?.message ?? e)};
            }
            mark('recovery:injected', {newSessionId});
        }
    }

    // T6 旧卷改名：只复原本事务该做的改名；期间被用户改名则以用户为准。
    let oldTarget = journal.oldTarget ?? null;
    try {
        const titleNow = await host.getTitle(sourceId);
        if (oldTarget && titleNow !== oldTarget) {
            if (titleNow === journal.oldTitle) await host.renameSession(sourceId, oldTarget);
            else {
                mark('recovery:keep-user-title', {sessionId: sourceId, title: titleNow});
                oldTarget = null;
            }
        }
    } catch (e) {
        abandon('rename-old-failed', e?.message ?? e);
        clear();
        return {status: 'abandoned', reason: 'rename-old-failed', newSessionId, error: String(e?.message ?? e)};
    }

    // T7 新卷改名（与正常事务一致：按预演名字定名）
    try {
        if (journal.newTarget) await host.renameSession(newSessionId, journal.newTarget);
    } catch (e) {
        abandon('rename-new-failed', e?.message ?? e);
        clear();
        return {status: 'abandoned', reason: 'rename-new-failed', newSessionId, error: String(e?.message ?? e)};
    }

    // T8 提交：与正常事务同一段（索引七字段 + turn_counts + 旧卷只读 + 待清理删除）
    let turnCount = Number(journal.turnCount) || 0;
    try {
        const events2 = await host.listEvents(sourceId);
        if (Array.isArray(events2)) turnCount = countTurns(events2) || turnCount;
    } catch { /* 读不到就用日志里的轮次 */ }
    const commit = commitCluster({
        index, persistence, state, sessionId: sourceId, newSessionId, clusterId: journal.clusterId,
        oldVolume: journal.oldVolume ?? 0,
        plan: {independent: !!journal.independent, oldTarget, oldK: journal.oldK ?? 0,
            newTarget: journal.newTarget, newK: journal.newK},
        turnCount, mark, now,
    });
    clear();
    return {status: 'resumed', newSessionId, degraded: commit.degraded};
}
