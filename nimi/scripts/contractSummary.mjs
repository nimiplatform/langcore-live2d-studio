// Read only the trial receipts and compare interpretation of the exact same input.
// Transport failures have no quality score. Unreported token fields stay empty.
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import assert from 'node:assert/strict';

const dir = process.argv[2];
const read = (f) => readFileSync(join(dir, f));
const load = (f) => JSON.parse(read(f));
const hash = (data) => createHash('sha256').update(data).digest('hex');
const json = (f, obj) => writeFileSync(join(dir, f), JSON.stringify(obj, null, 2) + '\n');
function csv(f, rows) {
  const fields = Array.from(new Set(rows.flatMap(Object.keys)));
  const escape = (value) => '"' + String(value ?? '').replaceAll('"', '""') + '"';
  writeFileSync(
    join(dir, f),
    [fields.join(','), ...rows.map((row) => fields.map((key) => escape(row[key])).join(','))].join('\n') +
      '\n',
  );
}
const ledger = readdirSync(join(dir, 'submissions'))
  .filter((f) => /^attempt-\d+\.json$/.test(f))
  .map((f) => load('submissions/' + f))
  .sort((a, b) => a.attempt - b.attempt);
assert.ok(ledger.length <= 8 && ledger.filter((a) => a.status === 'success').length <= 5);
assert.equal(new Set(ledger.map((a) => a.jobId)).size, ledger.length);
const runs = [],
  seams = [],
  costs = [];
for (const row of ledger) {
  assert.ok(['failed', 'success'].includes(row.status));
  assert.ok(row.jobId);
  costs.push({
    attempt: row.attempt,
    run: row.run,
    sample: row.sample,
    image: row.input,
    prompt: row.version,
    promptSha256: hash(read('prompts/' + row.version + '.txt')),
    startUTC: row.submittedAt,
    endUTC: row.observedAt,
    seconds: row.seconds,
    jobId: row.jobId,
    trace: row.trace,
    status: row.status,
    layer: row.layer,
    reason: row.reason,
    usage: row.usageStatus,
    referenceInput: row.reference?.input,
    referenceOutput: row.reference?.output,
    referenceReasoning: row.reference?.reasoning,
    authorInput: row.author?.input,
    authorOutput: row.author?.output,
    authorReasoning: row.author?.reasoning,
    svgSha256: row.svgSha256,
  });
  if (row.status !== 'success') continue;
  const base = 'run' + row.run;
  const source = read(base + '/source.svg');
  assert.equal(hash(source), row.svgSha256);
  const primary = load(base + '/initial/summary.json');
  const report = load(base + '/initial/qa/contract.json');
  const raw = load(base + '/initial/qa/seams.json');
  const sourceGeometry = load(base + '/initial/qa/source.json');
  const metrics = raw.poses.flatMap(({ pose, pairs }) =>
    pairs.map(({ pair, ...m }) => ({
      run: row.run,
      sample: row.sample,
      prompt: row.version,
      pose,
      upper: pair[0],
      lower: pair[1],
      ...m,
    })),
  );
  seams.push(...metrics);
  const ratios = (filter) =>
    metrics
      .filter(filter)
      .map((m) => ({
        pose: m.pose,
        pair: m.upper + ' / ' + m.lower,
        contacts: m.contacts,
        lines: m.samples,
        ratio: m.samples ? m.contacts / m.samples : 0,
      }))
      .sort((a, b) => a.ratio - b.ratio);
  const shoulder = ratios(
    (m) => m.lower.startsWith('sleeve_') || (m.lower.startsWith('arm_') && !m.upper.startsWith('sleeve_')),
  );
  const waist = ratios((m) => m.lower === 'skirt_pleated');
  const alt = report.hiddenPaint;
  const groups = ['eye_R_closed', 'eye_L_closed', 'mouth_open'].map((id) => {
    const g = report.groups.find((a) => a.id === id);
    const paint = alt.filter((a) => (id === 'mouth_open' ? a.id.startsWith('mouth_') : a.id === id));
    return {
      id,
      present: g.count === 1,
      hidden: g.hidden,
      painted: paint.every((a) => a.nonempty),
      aligned: report.registered.find((a) => a.id === id)?.aligned ?? false,
    };
  });
  const split = existsSync(join(dir, base, 'separated', 'summary.json'))
    ? load(base + '/separated/summary.json')
    : null;
  if (split) {
    assert.equal(split.sourceSha256, primary.sourceSha256);
    const [before, after] = ['initial', 'separated'].map((d) =>
      unzipSync(read(base + '/' + d + '/export/character.zip')),
    );
    const parts = Object.keys(before).filter((k) => k.startsWith('parts/'));
    const same = parts.filter((k) => hash(before[k]) === hash(after[k]));
    const rig = (zip) => JSON.parse(new TextDecoder().decode(zip['rig.json']));
    const [a, b] = [rig(before), rig(after)];
    const sameNativeFrames = Object.fromEntries(
      readdirSync(join(dir, base, 'initial/motion'))
        .filter((f) => f.endsWith('.png'))
        .map((f) => [
          f.slice(0, -4),
          read(base + '/initial/motion/' + f).equals(read(base + '/separated/motion/' + f)),
        ]),
    );
    const check = {
      parts: parts.length,
      identicalPngs: same.length,
      sameParts: JSON.stringify(a.parts) === JSON.stringify(b.parts),
      sameAnchors: ['headPivot', 'neckPivot', 'eyeRCenter', 'eyeLCenter', 'mouthCenter'].every(
        (k) => JSON.stringify(a[k]) === JSON.stringify(b[k]),
      ),
      sameAvatar: hash(before['avatar.png']) === hash(after['avatar.png']),
      samePsd: read(base + '/initial/export/character.psd').equals(
        read(base + '/separated/export/character.psd'),
      ),
      sameNativeFrames,
      sameSeams: read(base + '/initial/qa/seams.json').equals(read(base + '/separated/qa/seams.json')),
    };
    json(base + '/split-check.json', check);
  }
  const clipping = primary.clips.every(
    (c) => c.changedInside > 0 && !c.changedOutside && !c.visibleWithoutMask,
  );
  const usable = groups.every((g) => g.painted && g.aligned) && clipping;
  const ready =
    primary.rendered &&
    usable &&
    !report.missing.length &&
    !report.unknown &&
    !report.warnings.length &&
    primary.seams.total > 0 &&
    primary.seams.connected === primary.seams.total;
  runs.push({
    run: row.run,
    sample: row.sample,
    version: row.version,
    jobId: row.jobId,
    parts: primary.parts,
    totalLeaves: report.totalLeaves,
    strictLeaves: report.strictLeaves,
    strictRate: report.strictRate,
    aliases: report.aliasCount,
    sideCorrections: report.sideCorrections.length,
    spatialSplits: report.spatialSplits,
    unmapped: report.unknown,
    fallbacks: report.fallbacks,
    manualMappings: report.manualMappings,
    hiddenGroups: groups,
    rawHiddenContract: report.hiddenPass,
    rawExpressionUsable: usable,
    sourceContract: report.strictContract,
    autoRendered: primary.rendered,
    stageWithOriginalArt: ready,
    rawGate: primary.ready,
    splitGate: split?.ready,
    displayCorrections: split?.displayCorrections,
    static: primary.static,
    clips: primary.clips,
    seamTests: primary.seams.total,
    seamContacts: primary.seams.connected,
    issues: primary.seams.findings,
    neck: sourceGeometry.neck,
    faceHeight: sourceGeometry.faceHeight,
    quarterHeightMet: sourceGeometry.quarterHeightMet,
    at404: sourceGeometry.columns.find((c) => c.x === 404),
    weakestShoulder: shoulder[0],
    weakestWaist: waist[0],
  });
}
csv('jobs.csv', costs);
csv('seams.csv', seams);
const fields = ['referenceInput', 'referenceOutput', 'authorInput', 'authorOutput', 'authorReasoning'];
const reported = Object.fromEntries(fields.map((key) => [key, costs.reduce((s, c) => s + (c[key] ?? 0), 0)]));
const summary = {
  attempts: ledger.length,
  successful: runs.length,
  elapsedSeconds: Math.round(costs.reduce((v, a) => v + a.seconds, 0) * 10) / 10,
  missingTokenRows: costs
    .filter((c) => c.authorInput == null || c.referenceInput == null)
    .map((c) => c.attempt),
  reported,
  notes:
    'Counters reflect the Nimi Home call history. No unreported usage inferred. Reasoning is a subset of output. Raw gate includes native hidden declarations, stageWithOriginalArt checks generated pose artwork, clipping and measured joints. Split gate counts automatic visibility corrections separately.',
  runs,
};
json('summary.json', summary);
console.log(
  JSON.stringify({ attempts: summary.attempts, success: runs.length, reported, seams: seams.length }),
);
