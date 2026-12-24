/**
 * 发布检查用的最小 SemVer 范围匹配：无第三方依赖，只校验本仓库声明的范围。
 * 语义与宿主一致（`semver.satisfies(version, range, {includePrerelease: true})`），
 * 支持 `||` 并集、空格分隔的比较组，以及 `= > >= < <= ^ ~` 与 `*`。
 */

function parse(version) {
    const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(version).trim());
    if (!match) throw new Error(`Invalid semantic version: ${JSON.stringify(version)}`);
    return {major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]),
        prerelease: match[4] ? match[4].split('.').map(id => (/^\d+$/.test(id) ? Number(id) : id)) : []};
}

function compareIdentifier(a, b) {
    const aNumber = typeof a === 'number';
    const bNumber = typeof b === 'number';
    if (aNumber && bNumber) return Math.sign(a - b);
    if (aNumber) return -1; // 数字标识符优先级低于字母
    if (bNumber) return 1;
    return a === b ? 0 : (a < b ? -1 : 1);
}

export function compareVersions(a, b) {
    const left = parse(a);
    const right = parse(b);
    for (const key of ['major', 'minor', 'patch']) {
        if (left[key] !== right[key]) return Math.sign(left[key] - right[key]);
    }
    if (!left.prerelease.length && !right.prerelease.length) return 0;
    if (!left.prerelease.length) return 1; // 正式版高于同号预发布
    if (!right.prerelease.length) return -1;
    const length = Math.max(left.prerelease.length, right.prerelease.length);
    for (let index = 0; index < length; index += 1) {
        const aId = left.prerelease[index];
        const bId = right.prerelease[index];
        if (aId === undefined) return -1;
        if (bId === undefined) return 1;
        const order = compareIdentifier(aId, bId);
        if (order !== 0) return order;
    }
    return 0;
}

/** 展开一个比较符为若干 [{operator, version}] 比较项。 */
function comparatorsOf(token) {
    const expanded = /^(\^|~)(.+)$/.exec(token);
    if (expanded) {
        const base = parse(expanded[2]);
        const lower = `${base.major}.${base.minor}.${base.patch}${base.prerelease.length ? `-${base.prerelease.join('.')}` : ''}`;
        const upper = expanded[1] === '^'
            ? (base.major > 0 ? `${base.major + 1}.0.0-0`
                : base.minor > 0 ? `0.${base.minor + 1}.0-0` : `0.0.${base.patch + 1}-0`)
            : (base.prerelease.length ? `${base.major}.${base.minor}.${base.patch + 1}-0`
                : `${base.major}.${base.minor + 1}.0-0`);
        return [{operator: '>=', version: lower}, {operator: '<', version: upper}];
    }
    const operator = /^(>=|<=|>|<|=)?(.*)$/.exec(token);
    const target = operator[2];
    if (target === '' || target === '*' || target === 'x' || target === 'X') return [];
    return [{operator: operator[1] || '=', version: target}];
}

function testComparator(version, {operator, version: target}) {
    const order = compareVersions(version, target);
    switch (operator) {
        case '>': return order > 0;
        case '>=': return order >= 0;
        case '<': return order < 0;
        case '<=': return order <= 0;
        default: return order === 0;
    }
}

/**
 * @param {string} version 待检查的运行时版本。
 * @param {string} range SemVer 范围，支持 `||` 并集。
 * @returns {boolean} 与宿主 `includePrerelease: true` 判定一致的结果。
 */
export function satisfiesRange(version, range) {
    if (typeof range !== 'string' || range.trim() === '') return false;
    parse(version);
    return range.split('||').some(set => set.trim().split(/\s+/).filter(Boolean)
        .map(comparatorsOf).flat().every(comparator => testComparator(version, comparator)));
}
